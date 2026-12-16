import { EventBus } from '@nestjs/cqrs';
import type { ConsumedCommandEnvelope } from '@lib-infrastructure/events';
import type { IdentityProviderPort } from '../../application/ports/identity-provider.port';
import type { UserRepositoryPort } from '../../application/ports/user-repository.port';
import { UserStatusCommandsController } from './user-status.controller';

it('disables and enables idempotently while preserving result correlation', async () => {
  const account = {
    userId: 'u',
    username: 'user',
    enabled: true,
    emailVerified: false,
  };
  const identity = {
    get: jest.fn(async () => ({ ...account })),
    setEnabled: jest.fn(async (_id: string, enabled: boolean) => {
      account.enabled = enabled;
    }),
    logout: jest.fn(),
  };
  const profiles = { recordStatus: jest.fn() };
  const publish = jest.fn();
  const controller = new UserStatusCommandsController(
    identity as unknown as IdentityProviderPort,
    profiles as unknown as UserRepositoryPort,
    { publish } as unknown as EventBus,
    {} as never,
  );
  const envelope = {
    data: { userId: 'u' },
    correlationId: 'workflow',
    causationId: 'attempt',
  } as ConsumedCommandEnvelope<{ userId: string }>;
  await controller.disable(envelope);
  await controller.disable(envelope);
  await controller.enable(envelope);
  await controller.enable(envelope);
  expect(identity.setEnabled.mock.calls).toEqual([
    ['u', false],
    ['u', true],
  ]);
  expect(profiles.recordStatus).toHaveBeenCalledTimes(4);
  expect(publish.mock.calls.map(([event]) => event.data)).toEqual([
    { ok: true, alreadyDone: false, previousStatus: 'active' },
    { ok: true, alreadyDone: true, previousStatus: 'disabled' },
    { ok: true, alreadyDone: false },
    { ok: true, alreadyDone: true },
  ]);
  for (const [event] of publish.mock.calls)
    expect(event).toMatchObject({
      correlationId: 'workflow',
      causationId: 'attempt',
    });
});

it('returns a correlated business failure when the account does not exist', async () => {
  const { ApplicationError } =
    await import('../../application/errors/application-error');
  const publish = jest.fn();
  const identity = {
    get: jest
      .fn()
      .mockRejectedValue(
        new ApplicationError('USER_NOT_FOUND', 'User not found'),
      ),
  };
  const controller = new UserStatusCommandsController(
    identity as unknown as IdentityProviderPort,
    {} as UserRepositoryPort,
    { publish } as unknown as EventBus,
    {} as never,
  );
  const envelope = {
    data: { userId: 'missing' },
    correlationId: 'workflow',
    causationId: 'attempt',
  } as ConsumedCommandEnvelope<{ userId: string }>;
  await controller.disable(envelope);
  expect(publish.mock.calls[0][0]).toMatchObject({
    correlationId: 'workflow',
    causationId: 'attempt',
    data: {
      ok: false,
      error: { code: 'USER_NOT_FOUND', message: 'User not found' },
    },
  });
});

it.each(['disable', 'enable'] as const)(
  'rejects an expired %s before accessing the identity provider',
  async (method) => {
    const identity = { get: jest.fn() };
    const publish = jest.fn();
    const controller = new UserStatusCommandsController(
      identity as unknown as IdentityProviderPort,
      {} as UserRepositoryPort,
      { publish } as unknown as EventBus,
      {} as never,
    );
    await controller[method]({
      data: { userId: 'u', expiresAt: '2000-01-01T00:00:00.000Z' },
      correlationId: 'workflow',
      causationId: 'attempt',
    } as ConsumedCommandEnvelope<{ userId: string; expiresAt: string }>);
    expect(identity.get).not.toHaveBeenCalled();
    expect(publish.mock.calls[0][0]).toMatchObject({
      correlationId: 'workflow',
      causationId: 'attempt',
      data: { ok: false, error: { code: 'EXPIRED' } },
    });
  },
);

it.each([
  {
    method: 'disable' as const,
    command: 'identity.disable_user',
    initialEnabled: true,
    expectedData: { ok: true, alreadyDone: false, previousStatus: 'active' },
  },
  {
    method: 'enable' as const,
    command: 'identity.enable_user',
    initialEnabled: false,
    expectedData: { ok: true, alreadyDone: false },
  },
])(
  'records a receipt on first $method with operationKey and replays without calling Keycloak',
  async ({ method, command, initialEnabled, expectedData }) => {
    const account = {
      userId: 'u',
      username: 'user',
      enabled: initialEnabled,
      emailVerified: false,
    };
    const identity = {
      get: jest.fn(async () => ({ ...account })),
      setEnabled: jest.fn(async (_id: string, enabled: boolean) => {
        account.enabled = enabled;
      }),
      logout: jest.fn(),
    };
    const profiles = { recordStatus: jest.fn() };
    const receipts = {
      prepare: jest
        .fn()
        .mockImplementationOnce(
          async (_key, _command, _expiry, previousStatus) => ({
            state: 'pending',
            previousStatus: await previousStatus(),
          }),
        )
        .mockResolvedValue({ state: 'done', resultPayload: expectedData }),
      resume: jest.fn().mockResolvedValue(undefined),
      finish: jest.fn().mockResolvedValue(undefined),
    };
    const publish = jest.fn();
    const controller = new UserStatusCommandsController(
      identity as unknown as IdentityProviderPort,
      profiles as unknown as UserRepositoryPort,
      { publish } as unknown as EventBus,
      receipts as never,
    );

    // 1. First execution claims and finishes receipt.
    await controller[method]({
      data: {
        userId: 'u',
        operationKey: `key-${method}`,
        expiresAt: '2099-01-01T00:00:00.000Z',
      },
      correlationId: 'workflow',
      causationId: 'attempt-1',
    } as ConsumedCommandEnvelope<{
      userId: string;
      operationKey: string;
      expiresAt: string;
    }>);
    expect(receipts.prepare).toHaveBeenCalledWith(
      `key-${method}`,
      command,
      expect.any(String),
      expect.any(Function),
      expect.any(String),
      undefined,
    );
    expect(receipts.resume).toHaveBeenCalledWith(`key-${method}`, 'attempt-1');
    expect(receipts.finish).toHaveBeenCalledWith(
      `key-${method}`,
      expectedData,
      'attempt-1',
      undefined,
    );
    expect(publish.mock.calls[0][0]).toMatchObject({
      correlationId: 'workflow',
      causationId: 'attempt-1',
      data: expectedData,
    });

    const getCalls = identity.get.mock.calls.length;
    const setEnabledCalls = identity.setEnabled.mock.calls.length;
    const logoutCalls = identity.logout.mock.calls.length;
    const recordStatusCalls = profiles.recordStatus.mock.calls.length;

    // 2. Replay after lost result (still valid expiresAt) does not call Keycloak again.
    await controller[method]({
      data: {
        userId: 'u',
        operationKey: `key-${method}`,
        expiresAt: '2099-01-01T00:00:00.000Z',
      },
      correlationId: 'workflow',
      causationId: 'attempt-2',
    } as ConsumedCommandEnvelope<{
      userId: string;
      operationKey: string;
      expiresAt: string;
    }>);

    // 3. Replay after expiry still replays the stored receipt without touching Keycloak.
    await controller[method]({
      data: {
        userId: 'u',
        operationKey: `key-${method}`,
        expiresAt: '2000-01-01T00:00:00.000Z',
      },
      correlationId: 'workflow',
      causationId: 'attempt-3',
    } as ConsumedCommandEnvelope<{
      userId: string;
      operationKey: string;
      expiresAt: string;
    }>);

    expect(identity.get).toHaveBeenCalledTimes(getCalls);
    expect(identity.setEnabled).toHaveBeenCalledTimes(setEnabledCalls);
    expect(identity.logout).toHaveBeenCalledTimes(logoutCalls);
    expect(profiles.recordStatus).toHaveBeenCalledTimes(recordStatusCalls);
    expect(receipts.resume).toHaveBeenCalledTimes(method === 'disable' ? 2 : 1);
    expect(receipts.finish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[1][0]).toMatchObject({
      correlationId: 'workflow',
      causationId: 'attempt-2',
      data: expectedData,
    });
    expect(publish.mock.calls[2][0]).toMatchObject({
      correlationId: 'workflow',
      causationId: 'attempt-3',
      data: expectedData,
    });
  },
);

it.each([
  { method: 'disable' as const, command: 'identity.disable_user' },
  { method: 'enable' as const, command: 'identity.enable_user' },
])(
  'rejects expired %s with operationKey and no stored receipt with a durable expiry receipt',
  async ({ method, command }) => {
    const identity = {
      get: jest.fn(),
      setEnabled: jest.fn(),
      logout: jest.fn(),
    };
    const profiles = { recordStatus: jest.fn() };
    const receipts = {
      prepare: jest.fn().mockResolvedValue({
        state: 'done',
        resultPayload: {
          ok: false,
          error: { code: 'EXPIRED', message: 'Command expired' },
        },
      }),
      resume: jest.fn(),
      finish: jest.fn(),
    };
    const publish = jest.fn();
    const controller = new UserStatusCommandsController(
      identity as unknown as IdentityProviderPort,
      profiles as unknown as UserRepositoryPort,
      { publish } as unknown as EventBus,
      receipts as never,
    );
    await controller[method]({
      data: {
        userId: 'u',
        operationKey: `expired-${method}`,
        expiresAt: '2000-01-01T00:00:00.000Z',
      },
      correlationId: 'workflow',
      causationId: 'attempt-expired',
    } as ConsumedCommandEnvelope<{
      userId: string;
      operationKey: string;
      expiresAt: string;
    }>);
    expect(receipts.prepare).toHaveBeenCalledWith(
      `expired-${method}`,
      command,
      expect.any(String),
      expect.any(Function),
      expect.any(String),
      undefined,
    );
    expect(identity.get).not.toHaveBeenCalled();
    expect(identity.setEnabled).not.toHaveBeenCalled();
    expect(identity.logout).not.toHaveBeenCalled();
    expect(profiles.recordStatus).not.toHaveBeenCalled();
    expect(receipts.resume).not.toHaveBeenCalled();
    expect(receipts.finish).not.toHaveBeenCalled();
    expect(publish.mock.calls[0][0]).toMatchObject({
      correlationId: 'workflow',
      causationId: 'attempt-expired',
      data: {
        ok: false,
        error: { code: 'EXPIRED', message: 'Command expired' },
      },
    });
  },
);

it.each(['disable', 'enable'] as const)(
  'recovers a pending %s after Mongo fails, even after expiry',
  async (method) => {
    const enabled = method === 'enable';
    const account = {
      userId: 'u',
      username: 'user',
      enabled: !enabled,
      emailVerified: false,
    };
    let receipt: any;
    const identity = {
      get: jest.fn(async () => ({ ...account })),
      setEnabled: jest.fn(async (_id, next) => {
        account.enabled = next;
      }),
      logout: jest.fn(),
    };
    const profiles = {
      recordStatus: jest
        .fn()
        .mockRejectedValueOnce(new Error('Mongo failed'))
        .mockResolvedValue(undefined),
    };
    const receipts = {
      prepare: jest.fn(
        async (_key, _command, _expiry, previousStatus) =>
          (receipt ??= {
            state: 'pending',
            previousStatus: await previousStatus(),
          }),
      ),
      resume: jest.fn(),
      finish: jest.fn(async (_key, data) => {
        receipt = { ...receipt, state: 'done', resultPayload: data };
      }),
    };
    const publish = jest.fn();
    const controller = new UserStatusCommandsController(
      identity as never,
      profiles as never,
      { publish } as never,
      receipts as never,
    );
    const envelope: any = {
      data: { userId: 'u', operationKey: method },
      correlationId: 'workflow',
      causationId: 'first',
    };
    await expect(controller[method](envelope)).rejects.toThrow('Mongo failed');
    expect(account.enabled).toBe(enabled);
    expect(receipt).toMatchObject({
      state: 'pending',
      previousStatus: enabled ? 'disabled' : 'active',
    });
    expect(publish).not.toHaveBeenCalled();
    envelope.data.expiresAt = '2000-01-01T00:00:00.000Z';
    envelope.causationId = 'retry';
    await controller[method](envelope);
    expect(receipt).toMatchObject({
      state: 'done',
      resultPayload: { ok: true, alreadyDone: false },
    });
    expect(publish.mock.calls[0][0]).toMatchObject({
      causationId: 'retry',
      data: { ok: true, alreadyDone: false },
    });
  },
);

it.each(['BUSY_RETRY', 'CANCELLED'])(
  'returns %s without touching Keycloak',
  async (code) => {
    const identity = {
      get: jest.fn(),
      setEnabled: jest.fn(),
      logout: jest.fn(),
    };
    const receipts = {
      prepare: jest.fn().mockResolvedValue({
        resultPayload: { ok: false, error: { code, message: code } },
      }),
      resume: jest.fn(),
      finish: jest.fn(),
    };
    const publish = jest.fn();
    const controller = new UserStatusCommandsController(
      identity as never,
      {} as never,
      { publish } as never,
      receipts as never,
    );
    const data = {
      userId: 'u',
      operationKey: code === 'BUSY_RETRY' ? 'enable' : 'disable',
      ...(code === 'BUSY_RETRY' ? { cancelsOperationKey: 'disable' } : {}),
    };
    await controller[code === 'BUSY_RETRY' ? 'enable' : 'disable']({
      id: 'owner',
      data,
      correlationId: 'workflow',
      causationId: 'attempt',
    } as never);
    expect(receipts.prepare).toHaveBeenCalledWith(
      data.operationKey,
      code === 'BUSY_RETRY' ? 'identity.enable_user' : 'identity.disable_user',
      undefined,
      expect.any(Function),
      'owner',
      code === 'BUSY_RETRY' ? 'disable' : undefined,
    );
    expect(identity.get).not.toHaveBeenCalled();
    expect(identity.setEnabled).not.toHaveBeenCalled();
    expect(identity.logout).not.toHaveBeenCalled();
    expect(receipts.finish).not.toHaveBeenCalled();
    expect(publish.mock.calls[0][0]).toMatchObject({
      data: { ok: false, error: { code } },
    });
  },
);

it('stops before a Keycloak mutation when the execution lease is lost', async () => {
  const identity = { get: jest.fn(), setEnabled: jest.fn(), logout: jest.fn() };
  const receipts = {
    prepare: jest
      .fn()
      .mockResolvedValue({ state: 'pending', previousStatus: 'active' }),
    resume: jest.fn().mockRejectedValue(new Error('Operation lease lost')),
    finish: jest.fn(),
  };
  const publish = jest.fn();
  const controller = new UserStatusCommandsController(
    identity as never,
    {} as never,
    { publish } as never,
    receipts as never,
  );
  await expect(
    controller.disable({
      id: 'owner',
      data: { userId: 'u', operationKey: 'disable' },
    } as never),
  ).rejects.toThrow('Operation lease lost');
  expect(identity.get).not.toHaveBeenCalled();
  expect(identity.setEnabled).not.toHaveBeenCalled();
  expect(identity.logout).not.toHaveBeenCalled();
  expect(receipts.finish).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it.each([undefined, 'disable'])(
  'rejects cancellation without a distinct own operation key: %s',
  async (operationKey) => {
    const identity = { get: jest.fn() };
    const receipts = { prepare: jest.fn() };
    const publish = jest.fn();
    const controller = new UserStatusCommandsController(
      identity as never,
      {} as never,
      { publish } as never,
      receipts as never,
    );
    await controller.enable({
      data: { userId: 'u', operationKey, cancelsOperationKey: 'disable' },
    } as never);
    expect(receipts.prepare).not.toHaveBeenCalled();
    expect(identity.get).not.toHaveBeenCalled();
    expect(publish.mock.calls[0][0]).toMatchObject({
      data: { ok: false, error: { code: 'VALIDATION_ERROR' } },
    });
  },
);

it('verify-reads and re-applies enable only for a confirmed forward change', async () => {
  const account = {
    userId: 'u',
    username: 'user',
    enabled: false,
    emailVerified: false,
  };
  let reads = 0;
  const identity = {
    get: jest.fn(async () => {
      if (++reads === 2) account.enabled = false;
      return { ...account };
    }),
    setEnabled: jest.fn(async (_id, enabled) => {
      account.enabled = enabled;
    }),
  };
  const receipts = {
    prepare: jest.fn(async (_key, _command, _expiry, previous) => ({
      state: 'pending',
      previousStatus: await previous(),
    })),
    resume: jest.fn(),
    finish: jest.fn(async (_key, data) => {
      expect(account.enabled).toBe(true);
      expect(data).toMatchObject({ enabled: true, reason: 'FORWARD_CHANGED' });
    }),
  };
  const publish = jest.fn();
  const controller = new UserStatusCommandsController(
    identity as never,
    { recordStatus: jest.fn() } as never,
    { publish } as never,
    receipts as never,
  );
  await controller.enable({
    id: 'owner',
    data: {
      userId: 'u',
      operationKey: 'enable',
      cancelsOperationKey: 'disable',
    },
  } as never);
  expect(identity.setEnabled).toHaveBeenCalledTimes(2);
  expect(receipts.finish).toHaveBeenCalledWith(
    'enable',
    expect.objectContaining({ enabled: true }),
    'owner',
    'disable',
  );
});
