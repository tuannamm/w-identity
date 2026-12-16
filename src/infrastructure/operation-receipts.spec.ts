import type {
  DatabaseConnection,
  UnitOfWork,
} from '@lib-infrastructure/database';
import { OperationReceipts } from './operation-receipts';
import { IDENTITY_LEASE_MS } from './identity-lease.config';

function setup() {
  const session = {
    withTransaction: jest.fn(async (fn) => fn()),
    endSession: jest.fn(),
  };
  const outerSession = { outer: true };
  const collection = {
    findOne: jest.fn(),
    insertOne: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
  };
  const db = {
    collection: jest.fn(() => collection),
    startSession: jest.fn(async () => session),
  };
  const uow = { currentSession: () => outerSession };
  return {
    receipts: new OperationReceipts(
      db as unknown as DatabaseConnection,
      uow as UnitOfWork,
    ),
    collection,
    session,
    outerSession,
  };
}

it('commits an intent in a separate transaction before any external mutation', async () => {
  const { receipts, collection, session } = setup();
  const previous = jest.fn().mockResolvedValue('active');
  expect(
    await receipts.prepare('op', 'identity.disable_user', undefined, previous),
  ).toMatchObject({
    command: 'identity.disable_user',
    state: 'pending',
    previousStatus: 'active',
    leaseOwner: expect.any(String),
    leaseUntil: expect.any(Date),
  });
  expect(collection.insertOne).toHaveBeenCalledWith(
    expect.objectContaining({
      _id: 'op',
      state: 'pending',
      previousStatus: 'active',
    }),
    { session },
  );
  expect(session.endSession).toHaveBeenCalledTimes(1);
});

it('inserts EXPIRED and replays it without reading Keycloak', async () => {
  const { receipts, collection } = setup();
  const previous = jest.fn();
  const receipt = await receipts.prepare(
    'op',
    'identity.enable_user',
    '2000-01-01T00:00:00.000Z',
    previous,
  );
  expect(receipt).toMatchObject({
    state: 'done',
    resultPayload: { ok: false, error: { code: 'EXPIRED' } },
  });
  collection.findOne.mockResolvedValue(receipt);
  expect(
    await receipts.prepare('op', 'identity.enable_user', undefined, previous),
  ).toEqual(receipt);
  expect(previous).not.toHaveBeenCalled();
  expect(collection.insertOne).toHaveBeenCalledTimes(1);
});

it('resumes pending intent after expiry and rejects another command using its key', async () => {
  const { receipts, collection } = setup();
  const pending = {
    command: 'identity.disable_user',
    state: 'pending',
    previousStatus: 'active',
  };
  collection.findOne.mockResolvedValue(pending);
  const previous = jest.fn();
  expect(
    await receipts.prepare(
      'op',
      pending.command,
      '2000-01-01T00:00:00.000Z',
      previous,
    ),
  ).toMatchObject({
    ...pending,
    leaseUntil: expect.any(Date),
    leaseOwner: expect.any(String),
  });
  expect(previous).not.toHaveBeenCalled();
  await expect(
    receipts.prepare('op', 'identity.enable_user', undefined, previous),
  ).rejects.toThrow('Operation key belongs to another command');
});

it('retries a unique-key race and releases the independent session', async () => {
  const { receipts, collection, session } = setup();
  collection.insertOne.mockRejectedValue({ code: 11000 });
  await expect(
    receipts.prepare(
      'op',
      'identity.disable_user',
      undefined,
      async () => 'active',
    ),
  ).rejects.toMatchObject({ errorLabels: ['TransientTransactionError'] });
  expect(session.endSession).toHaveBeenCalledTimes(1);
});

it('checks committed lease ownership before external calls and fences finalization', async () => {
  const { receipts, collection, outerSession } = setup();
  const leaseUntil = new Date(Date.now() + IDENTITY_LEASE_MS);
  collection.findOne.mockResolvedValue({
    state: 'pending',
    leaseOwner: 'owner',
    leaseUntil,
  });
  await receipts.resume('op', 'owner');
  expect(collection.findOne).toHaveBeenNthCalledWith(1, {
    _id: 'op',
    state: 'pending',
    leaseOwner: 'owner',
    leaseUntil: { $gt: expect.any(Date) },
  });
  expect(collection.findOne).toHaveBeenNthCalledWith(
    2,
    {
      _id: 'op',
      state: 'pending',
      leaseOwner: 'owner',
      leaseUntil,
    },
    { session: outerSession },
  );
  const payload = { ok: true, alreadyDone: false };
  await receipts.finish('op', payload, 'owner');
  expect(collection.updateOne).toHaveBeenCalledWith(
    {
      _id: 'op',
      state: 'pending',
      leaseOwner: 'owner',
      leaseUntil: { $gt: expect.any(Date) },
    },
    { $set: { state: 'done', resultPayload: payload } },
    { session: outerSession },
  );
  collection.updateOne.mockResolvedValue({ matchedCount: 0 });
  await expect(receipts.finish('op', payload, 'owner')).rejects.toMatchObject({
    errorLabels: ['TransientTransactionError'],
  });
  collection.findOne.mockResolvedValue(null);
  await expect(receipts.resume('op', 'owner')).rejects.toMatchObject({
    code: 'OPERATION_UNCERTAIN',
  });
});

it('claims a fresh pending lease only after the previous lease expires', async () => {
  const { receipts, collection, session } = setup();
  const pending = {
    command: 'identity.disable_user',
    state: 'pending',
    previousStatus: 'active',
    leaseOwner: 'old',
    leaseUntil: new Date(Date.now() - 1),
  };
  collection.findOne.mockResolvedValue(pending);
  const previous = jest.fn();
  const result = await receipts.prepare(
    'op',
    pending.command,
    undefined,
    previous,
    'new',
  );
  expect(result.leaseOwner).toBe('new');
  expect(result.leaseUntil!.getTime()).toBeGreaterThan(
    Date.now() + IDENTITY_LEASE_MS - 1000,
  );
  expect(collection.updateOne).toHaveBeenCalledWith(
    expect.objectContaining({
      _id: 'op',
      state: 'pending',
      $or: expect.any(Array),
    }),
    { $set: { leaseOwner: 'new', leaseUntil: result.leaseUntil } },
    { session },
  );
  expect(previous).not.toHaveBeenCalled();
  collection.findOne.mockResolvedValue({
    ...pending,
    leaseUntil: new Date(Date.now() + IDENTITY_LEASE_MS),
  });
  await expect(
    receipts.prepare('op', pending.command, undefined, previous, 'new'),
  ).rejects.toMatchObject({ errorLabels: ['TransientTransactionError'] });
});

it.each([
  { name: 'missing', forward: null, reason: 'FORWARD_NOT_STARTED' },
  {
    name: 'expired pending',
    forward: {
      state: 'pending',
      previousStatus: 'active',
      leaseUntil: new Date(0),
    },
    reason: 'AMBIGUOUS_PENDING',
  },
  {
    name: 'already disabled',
    forward: { state: 'done', resultPayload: { ok: true, alreadyDone: true } },
    reason: 'FORWARD_ALREADY_DISABLED',
  },
  {
    name: 'business failure',
    forward: {
      state: 'done',
      resultPayload: { ok: false, error: { code: 'USER_NOT_FOUND' } },
    },
    reason: 'FORWARD_NOT_CHANGED',
  },
  {
    name: 'EXPIRED',
    forward: {
      state: 'done',
      resultPayload: { ok: false, error: { code: 'EXPIRED' } },
    },
    reason: 'FORWARD_NOT_CHANGED',
  },
  {
    name: 'changed',
    forward: { state: 'done', resultPayload: { ok: true, alreadyDone: false } },
    reason: undefined,
  },
  {
    name: 'cancelled',
    forward: {
      state: 'cancelled',
      cancellationResult: {
        ok: true,
        enabled: true,
        reason: 'FORWARD_CHANGED',
      },
    },
    reason: 'FORWARD_CHANGED',
  },
])(
  'cancels $name using the persisted ownership decision',
  async ({ forward, reason }) => {
    const { receipts, collection, session } = setup();
    collection.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        forward ? { command: 'identity.disable_user', ...forward } : null,
      );
    const previous = jest.fn().mockResolvedValue('disabled');
    const receipt = await receipts.prepare(
      'enable',
      'identity.enable_user',
      undefined,
      previous,
      'owner',
      'disable',
    );
    if (reason) {
      expect(receipt).toMatchObject({
        state: 'done',
        resultPayload: {
          ok: true,
          enabled: reason === 'FORWARD_CHANGED',
          reason,
        },
      });
      expect(previous).not.toHaveBeenCalled();
      if (reason === 'AMBIGUOUS_PENDING')
        expect(receipt.resultPayload?.skipped).toBe(reason);
      else expect(receipt.resultPayload?.skipped).toBeUndefined();
    } else {
      expect(receipt).toMatchObject({
        state: 'pending',
        previousStatus: 'disabled',
        leaseOwner: 'owner',
      });
      expect(previous).toHaveBeenCalledTimes(1);
    }
    if (!forward)
      expect(collection.insertOne).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          _id: 'disable',
          state: 'cancelled',
          cancellationResult: expect.objectContaining({
            enabled: false,
            reason,
          }),
        }),
        { session },
      );
    else if (forward.state !== 'cancelled')
      expect(collection.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'disable', state: forward.state }),
        expect.objectContaining({
          $set: expect.objectContaining({ state: 'cancelled' }),
        }),
        { session },
      );
    else expect(collection.updateOne).not.toHaveBeenCalled();
    expect(collection.insertOne).toHaveBeenLastCalledWith(
      expect.objectContaining({
        _id: 'enable',
        state: reason ? 'done' : 'pending',
      }),
      { session },
    );
  },
);

it('returns BUSY_RETRY without changing a live lease or deciding a running cancellation', async () => {
  for (const forward of [
    {
      command: 'identity.disable_user',
      state: 'pending',
      leaseUntil: new Date(Date.now() + IDENTITY_LEASE_MS),
    },
    {
      command: 'identity.disable_user',
      state: 'cancelled',
      cancellationOperationKey: 'another-compensation',
    },
  ]) {
    const { receipts, collection } = setup();
    collection.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(forward);
    const previous = jest.fn();
    expect(
      await receipts.prepare(
        'enable',
        'identity.enable_user',
        undefined,
        previous,
        'owner',
        'disable',
      ),
    ).toMatchObject({
      resultPayload: { ok: false, error: { code: 'BUSY_RETRY' } },
    });
    expect(previous).not.toHaveBeenCalled();
    expect(collection.insertOne).not.toHaveBeenCalled();
    expect(collection.updateOne).not.toHaveBeenCalled();
  }
});

it('commits the cancellation decision with its own finalization', async () => {
  const { receipts, collection, outerSession } = setup();
  const data = { ok: true, enabled: true, reason: 'FORWARD_CHANGED' };
  await receipts.finish('enable', data, 'owner', 'disable');
  expect(collection.updateOne).toHaveBeenLastCalledWith(
    { _id: 'disable', state: 'cancelled', cancellationOperationKey: 'enable' },
    { $set: { cancellationResult: data } },
    { session: outerSession },
  );
});

it('replays CANCELLED without reading Keycloak or claiming a lease', async () => {
  const { receipts, collection } = setup();
  collection.findOne.mockResolvedValue({
    command: 'identity.disable_user',
    state: 'cancelled',
  });
  const previous = jest.fn();
  expect(
    await receipts.prepare(
      'disable',
      'identity.disable_user',
      undefined,
      previous,
    ),
  ).toMatchObject({
    state: 'cancelled',
    resultPayload: { ok: false, error: { code: 'CANCELLED' } },
  });
  expect(previous).not.toHaveBeenCalled();
  expect(collection.updateOne).not.toHaveBeenCalled();
});
