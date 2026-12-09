import type { Model } from 'mongoose';
import { DatabaseError } from '@lib-infrastructure/database';
import { UserProfileUpdatedEvent } from '../../../events/user-profile-updated.event';
import { UserRepository } from './user.repository';
import type { ProfileRecord } from './user-persistence.entity';

const names = { username: 'alice', displayName: 'Alice Nguyen' };
const record: ProfileRecord = {
  keycloakUserId: 'keycloak-sub',
  ...names,
  profileVersion: 1,
  locale: 'vi',
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-02'),
};
const query = (value: unknown) => ({
  lean: () => ({ exec: async () => value }),
});

function fixture(unchangedResult: unknown = record, txResult: unknown = record) {
  let active = false;
  const session = { transaction: true };
  const model = {
    findOne: jest.fn(() => query(txResult)),
    findOneAndUpdate: jest.fn((filter: Record<string, unknown>) =>
      query('$or' in filter ? txResult : unchangedResult),
    ),
  };
  const publish = jest.fn((_event: UserProfileUpdatedEvent) => {
    expect(active).toBe(true);
  });
  const run = jest.fn(async <T>(operation: () => Promise<T>): Promise<T> => {
    active = true;
    try {
      return await operation();
    } finally {
      active = false;
    }
  });
  const repository = new UserRepository(
    model as unknown as Model<ProfileRecord>,
  );
  Object.assign(repository, {
    uow: {
      run,
      inTransaction: () => active,
      currentSession: () => (active ? session : undefined),
    },
    eventBus: { publish },
  });
  return { repository, model, publish, run, session };
}

it('reads an absent profile without upserting and sanitizes read failures', async () => {
  const { repository, model } = fixture(null, null);
  expect(await repository.findByUserId('missing')).toBeNull();
  expect(model.findOne).toHaveBeenCalledWith(
    { keycloakUserId: 'missing' },
    null,
    { session: undefined },
  );
  model.findOne.mockImplementation(() => {
    throw new Error('mongodb://private:secret@host');
  });
  await expect(repository.findByUserId('missing')).rejects.toMatchObject({
    code: 'DEPENDENCY_UNAVAILABLE',
    message: 'Profile storage unavailable',
  });
});

it.each([{}, { locale: 'vi' }, { phoneNumber: '+84901234567' }])(
  'uses a non-transactional fast path when names stay unchanged, including profile patch %j',
  async (patch) => {
    const { repository, publish, run, model } = fixture(record, record);
    const profile = await repository.update('keycloak-sub', patch, names);
    expect(run).not.toHaveBeenCalled();
    expect(model.findOne).not.toHaveBeenCalled();
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { keycloakUserId: 'keycloak-sub', ...names },
      { $set: { ...patch, ...names } },
      { returnDocument: 'after', runValidators: true },
    );
    expect(publish).not.toHaveBeenCalled();
    expect(profile).not.toHaveProperty('profileVersion');
  },
);

it.each([
  ['creation', 1],
  ['displayName change', 2],
  ['username change', 2],
])(
  'emits exactly once with atomic profileVersion on %s inside a transaction',
  async (_case, profileVersion) => {
    const saved = { ...record, profileVersion };
    const { repository, model, publish, run, session } = fixture(null, saved);
    const profile = await repository.update(
      'keycloak-sub',
      { locale: 'vi' },
      names,
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(model.findOne).not.toHaveBeenCalled();
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(model.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      {
        keycloakUserId: 'keycloak-sub',
        $or: [
          { username: { $ne: names.username } },
          { displayName: { $ne: names.displayName } },
        ],
      },
      {
        $set: { locale: 'vi', ...names },
        $inc: { profileVersion: 1 },
        $setOnInsert: { keycloakUserId: 'keycloak-sub' },
      },
      expect.objectContaining({
        session,
        upsert: true,
        returnDocument: 'after',
        runValidators: true,
        setDefaultsOnInsert: true,
      }),
    );
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0][0]).toBeInstanceOf(UserProfileUpdatedEvent);
    expect(publish.mock.calls[0][0]).toMatchObject({
      type: 'user',
      action: 'profile_updated',
      version: 1,
      data: { userId: 'keycloak-sub', ...names, profileVersion },
    });
    expect(publish.mock.calls[0][0].activity).toBeUndefined();
    expect(profile).toMatchObject({
      userId: 'keycloak-sub',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(profile).not.toHaveProperty('_id');
    expect(profile).not.toHaveProperty('username');
    expect(profile).not.toHaveProperty('displayName');
    expect(profile).not.toHaveProperty('profileVersion');
  },
);

it('falls back to the non-transactional path on keycloakUserId duplicate-key race outside an outer transaction', async () => {
  const { repository, model, publish, run } = fixture(null, record);
  model.findOneAndUpdate
    .mockReturnValueOnce(query(null))
    .mockImplementationOnce(() => {
      throw { code: 11000, keyPattern: { keycloakUserId: 1 } };
    })
    .mockReturnValueOnce(query(record));

  const profile = await repository.update(
    'keycloak-sub',
    { locale: 'vi' },
    names,
  );
  expect(run).toHaveBeenCalledTimes(1);
  expect(model.findOneAndUpdate).toHaveBeenCalledTimes(3);
  expect(publish).not.toHaveBeenCalled();
  expect(profile.userId).toBe('keycloak-sub');
});

it.each([
  [
    'keycloakUserId keyPattern',
    { code: 11000, keyPattern: { keycloakUserId: 1 } },
  ],
  [
    'keycloakUserId keyValue',
    { code: 11000, keyValue: { keycloakUserId: 'keycloak-sub' } },
  ],
  [
    'keycloakUserId index message',
    {
      code: 11000,
      errmsg:
        'E11000 duplicate key error collection: db.users index: keycloakUserId_1 dup key',
    },
  ],
  ['write conflict', { errorLabels: ['TransientTransactionError'] }],
])(
  'marks %s as TransientTransactionError inside an outer transaction',
  async (_case, error) => {
    const { repository, model, publish, run } = fixture(null, record);
    model.findOneAndUpdate
      .mockReturnValueOnce(query(null))
      .mockImplementationOnce(() => {
        throw error;
      });
    try {
      await run(() => repository.update('keycloak-sub', {}, names));
      throw new Error('Expected storage failure');
    } catch (failure) {
      expect(failure).toBeInstanceOf(DatabaseError);
      expect(failure).toHaveProperty('errorLabels', [
        'TransientTransactionError',
      ]);
    }
    expect(publish).not.toHaveBeenCalled();
  },
);

it('preserves WriteConflict TransientTransactionError outside an outer transaction', async () => {
  const { repository, model, publish } = fixture(null, record);
  model.findOneAndUpdate
    .mockReturnValueOnce(query(null))
    .mockImplementationOnce(() => {
      throw { errorLabels: ['TransientTransactionError'] };
    });
  try {
    await repository.update('keycloak-sub', {}, names);
    throw new Error('Expected storage failure');
  } catch (failure) {
    expect(failure).toBeInstanceOf(DatabaseError);
    expect(failure).toHaveProperty('errorLabels', [
      'TransientTransactionError',
    ]);
  }
  expect(publish).not.toHaveBeenCalled();
});

it.each([
  ['other keyPattern', { code: 11000, keyPattern: { email: 1 } }],
  [
    'compound keyPattern',
    { code: 11000, keyPattern: { keycloakUserId: 1, tenantId: 1 } },
  ],
  ['other keyValue', { code: 11000, keyValue: { email: 'a@b.c' } }],
  ['other index message', { code: 11000, errmsg: 'index: email_1 dup key' }],
  ['bare 11000', { code: 11000 }],
])(
  'does not mark %s as TransientTransactionError',
  async (_case, error) => {
    for (const insideOuterTx of [false, true]) {
      const { repository, model, publish, run } = fixture(null, record);
      model.findOneAndUpdate
        .mockReturnValueOnce(query(null))
        .mockImplementationOnce(() => {
          throw error;
        });
      const execute = () =>
        insideOuterTx
          ? run(() => repository.update('keycloak-sub', {}, names))
          : repository.update('keycloak-sub', {}, names);
      try {
        await execute();
        throw new Error('Expected storage failure');
      } catch (failure) {
        expect(failure).toBeInstanceOf(DatabaseError);
        expect(failure).toMatchObject({
          code: 'DEPENDENCY_UNAVAILABLE',
          message: 'Profile storage unavailable',
        });
        expect(failure).not.toHaveProperty('errorLabels');
      }
      expect(publish).not.toHaveBeenCalled();
    }
  },
);

it('sanitizes write and publishing errors without leaking storage credentials', async () => {
  const { repository, model, publish } = fixture(null, record);
  model.findOneAndUpdate.mockImplementation(() => {
    throw new Error('mongodb://private:secret@host');
  });
  await expect(
    repository.update('keycloak-sub', {}, names),
  ).rejects.toMatchObject({
    code: 'DEPENDENCY_UNAVAILABLE',
    message: 'Profile storage unavailable',
  });
  expect(publish).not.toHaveBeenCalled();

  model.findOneAndUpdate.mockImplementation((filter: Record<string, unknown>) =>
    query('$or' in filter ? record : null),
  );
  publish.mockImplementation(() => {
    throw new Error('private outbox failure');
  });
  await expect(
    repository.update('keycloak-sub', {}, names),
  ).rejects.toMatchObject({
    code: 'DEPENDENCY_UNAVAILABLE',
    message: 'Profile storage unavailable',
  });
});
