import { StatusBackfill } from '../src/infrastructure/status-backfill';
import { randomUUID } from 'node:crypto';
import { Module, type INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  DatabaseModule,
  UnitOfWork,
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import { OUTBOX_COLLECTION } from '@lib-infrastructure/events';
import {
  CreateUserHandler,
  UpdateMyProfileHandler,
  UpdateUserHandler,
} from '../src/application/commands/identity-command.handlers';
import {
  CreateUserCommand,
  UpdateMyProfileCommand,
  UpdateUserCommand,
} from '../src/application/commands/identity.commands';
import type { IdentityProviderPort } from '../src/application/ports/identity-provider.port';
import { AuthorizationPolicy } from '../src/application/security/authorization.policy';
import { AdminSeeder } from '../src/bootstrap/admin.seeder';
import type { UserAccount } from '../src/domain/models/user-account';
import { UserRepository } from '../src/infrastructure/persistence/mongoose/user/user.repository';
import { profileEventImports } from './profile-events.fixture';

describe('user.profile_updated transactional outbox on real MongoDB', () => {
  let app: INestApplicationContext;
  let connection: DatabaseConnection;
  let repository: UserRepository;
  let uow: UnitOfWork;
  const names = { username: 'alice', displayName: 'Alice Nguyen' };
  const issuer = 'identity-events-test';
  const actor = { userId: 'keycloak-sub', issuer };
  const auth = new AuthorizationPolicy(issuer);

  beforeAll(async () => {
    class TestModule {}
    Module({
      imports: [
        ...profileEventImports,
        DatabaseModule.forRoot({
          uri: process.env.IDENTITY_TEST_MONGO_URI,
          dbName: `identity_events_${randomUUID().replaceAll('-', '')}`,
        }),
        DatabaseModule.forFeature([UserRepository]),
      ],
    })(TestModule);
    app = await NestFactory.createApplicationContext(TestModule, {
      logger: false,
      abortOnError: false,
    });
    connection = app.get(getDatabaseConnectionToken());
    repository = app.get(UserRepository);
    uow = app.get(UnitOfWork);
    expect((await connection.db!.admin().command({ hello: 1 })).setName).toBe(
      'rs0',
    );
  });
  beforeEach(async () => {
    await connection.collection('users').deleteMany({});
    await connection.collection(OUTBOX_COLLECTION).deleteMany({});
  });
  afterAll(async () => {
    try {
      if (connection) await connection.dropDatabase();
    } finally {
      if (app) await app.close();
    }
  });

  const events = () =>
    connection
      .collection(OUTBOX_COLLECTION)
      .find({ routingKey: 'user.profile_updated' })
      .toArray();

  function identityFixture() {
    const account: UserAccount = {
      userId: actor.userId,
      username: names.username,
      firstName: 'Alice',
      lastName: 'Nguyen',
      enabled: true,
      emailVerified: false,
    };
    const identity = {
      create: jest.fn(async () => account),
      get: jest.fn(async () => account),
      findByUsername: jest.fn(async (): Promise<UserAccount | null> => null),
      update: jest.fn(async (_id: string, patch: object) => {
        Object.assign(account, patch);
      }),
      setTemporaryPassword: jest.fn(async () => undefined),
    };
    return { account, identity: identity as unknown as IdentityProviderPort };
  }

  const statusEvents = async () =>
    (
      await connection
        .collection(OUTBOX_COLLECTION)
        .find({ routingKey: { $in: ['user.created', 'user.status_changed'] } })
        .sort({ seq: 1 })
        .toArray()
    ).map((row) => [row.routingKey, row.envelope.data]);

  it('emits user.created once and user.status_changed only on a real change', async () => {
    const created = [
      'user.created',
      { userId: actor.userId, status: 'active', entityVersion: 1 },
    ];
    await repository.recordCreated(actor.userId, true, names);
    await repository.recordCreated(actor.userId, true, names);
    expect(await statusEvents()).toEqual([created]);

    await repository.recordStatus(actor.userId, true, true, names);
    expect(await statusEvents()).toEqual([created]);
    await expect(
      uow.run(async () => {
        await repository.recordStatus(actor.userId, false, true, names);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await statusEvents()).toEqual([created]);

    // The stored status wins over a stale reading of the account.
    await repository.recordStatus(actor.userId, false, false, names);
    await repository.recordStatus(actor.userId, true, false, names);
    expect((await statusEvents()).slice(1)).toEqual(
      [
        ['disabled', 'active', 2],
        ['active', 'disabled', 3],
      ].map(([status, previousStatus, entityVersion]) => [
        'user.status_changed',
        { userId: actor.userId, status, previousStatus, entityVersion },
      ]),
    );
  });

  it('persists a missing status without announcing a status change', async () => {
    await repository.recordStatus(actor.userId, true, true, names);
    expect(
      await connection
        .collection('users')
        .findOne({ keycloakUserId: actor.userId }),
    ).toMatchObject({ status: 'active' });
    expect(await statusEvents()).toEqual([]);
    await repository.recordStatus(actor.userId, false, true, names);
    expect(await statusEvents()).toEqual([
      [
        'user.status_changed',
        {
          userId: actor.userId,
          status: 'disabled',
          previousStatus: 'active',
          entityVersion: 2,
        },
      ],
    ]);
  });

  it('backfills missing statuses from Keycloak once and preserves concurrent writes', async () => {
    const users = connection.collection('users');
    await users.insertMany([
      { keycloakUserId: 'active' },
      { keycloakUserId: 'disabled' },
      { keycloakUserId: 'race' },
      { keycloakUserId: 'known', status: 'disabled' },
    ]);
    const get = jest.fn(async (userId: string) => {
      if (userId === 'race')
        await users.updateOne(
          { keycloakUserId: userId },
          { $set: { status: 'disabled' } },
        );
      return {
        userId,
        username: userId,
        enabled: userId !== 'disabled',
        emailVerified: false,
      };
    });
    const backfill = new StatusBackfill(connection, {
      get,
    } as unknown as IdentityProviderPort);
    await Promise.all([backfill.onModuleInit(), backfill.onModuleInit()]);
    expect(await users.findOne({ keycloakUserId: 'active' })).toMatchObject({
      status: 'active',
    });
    for (const userId of ['disabled', 'race', 'known'])
      expect(await users.findOne({ keycloakUserId: userId })).toMatchObject({
        status: 'disabled',
      });
    const calls = get.mock.calls.length;
    await backfill.onModuleInit();
    expect(get).toHaveBeenCalledTimes(calls);
    expect(await users.countDocuments({ status: { $exists: false } })).toBe(0);
    expect(await events()).toHaveLength(0);
  });

  it('the admin seeder persists status for an existing Keycloak account', async () => {
    const { identity, account } = identityFixture();
    identity.findByUsername = jest.fn(async () => account);
    const seeder = new AdminSeeder(identity, repository);
    await seeder.seed({
      username: account.username,
      email: 'admin@example.test',
      password: 'temporary',
    });
    expect(
      await connection
        .collection('users')
        .findOne({ keycloakUserId: account.userId }),
    ).toMatchObject({ status: 'active' });
    await seeder.seed({
      username: account.username,
      email: 'admin@example.test',
      password: 'temporary',
    });
    expect(
      await connection
        .collection('users')
        .countDocuments({ keycloakUserId: account.userId }),
    ).toBe(1);
    expect(await statusEvents()).toHaveLength(0);
  });

  it('commits users and the exact v1 event together using the Keycloak sub', async () => {
    await uow.run(async () => {
      const profile = await repository.update(
        actor.userId,
        { locale: 'vi' },
        names,
      );
      expect(profile.userId).toBe(actor.userId);
      expect(await repository.findByUserId(actor.userId)).not.toBeNull();
      expect(await connection.collection('users').countDocuments({})).toBe(0);
      uow.beforeCommit(async () => {
        expect(
          await connection
            .collection(OUTBOX_COLLECTION)
            .countDocuments({}, { session: uow.currentSession() }),
        ).toBe(1);
        expect(await events()).toHaveLength(0);
      });
    });
    const user = await connection
      .collection('users')
      .findOne({ keycloakUserId: actor.userId });
    expect(user).toMatchObject({
      keycloakUserId: actor.userId,
      ...names,
      locale: 'vi',
      profileVersion: 1,
    });
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: 'w-identity',
      routingKey: 'user.profile_updated',
      status: 'pending',
      envelope: {
        type: 'user',
        action: 'profile_updated',
        version: 1,
        source: 'w-identity',
        data: { userId: actor.userId, ...names, profileVersion: 1 },
      },
    });
    expect(rows[0].envelope.data).toEqual({
      userId: actor.userId,
      ...names,
      profileVersion: 1,
    });
    expect(rows[0].envelope).not.toHaveProperty('activity');
    expect(rows[0].envelope.data.userId).not.toBe(user!._id.toString());
  });

  it.each(['creation', 'rename'])(
    'rolls back %s and an already flushed outbox row together',
    async (path) => {
      if (path === 'rename') await repository.update(actor.userId, {}, names);
      const before = await events();
      let flushed = false;
      await expect(
        uow.run(async () => {
          await repository.update(
            actor.userId,
            {},
            { ...names, displayName: 'Renamed User' },
          );
          uow.beforeCommit(async () => {
            expect(
              await connection
                .collection(OUTBOX_COLLECTION)
                .countDocuments({}, { session: uow.currentSession() }),
            ).toBe(before.length + 1);
            flushed = true;
            throw new Error('fail after outbox insertion');
          });
        }),
      ).rejects.toThrow('fail after outbox insertion');
      expect(flushed).toBe(true);
      expect(await events()).toHaveLength(before.length);
      const user = await connection
        .collection('users')
        .findOne({ keycloakUserId: actor.userId });
      if (path === 'creation') expect(user).toBeNull();
      else expect(user).toMatchObject({ ...names, profileVersion: 1 });
    },
  );

  it('emits on account creation and name changes, but not an email-only update', async () => {
    const { identity } = identityFixture();
    await new CreateUserHandler(
      identity,
      auth,
      () => 'temporary',
      repository,
    ).execute(
      new CreateUserCommand(
        { username: 'alice', email: 'alice@example.test' },
        actor,
      ),
    );
    expect(await events()).toHaveLength(1);
    expect((await events())[0].envelope.data).toEqual({
      userId: actor.userId,
      username: 'alice',
      displayName: 'Alice Nguyen',
      profileVersion: 1,
    });
    const handler = new UpdateUserHandler(identity, auth, repository);
    await handler.execute(
      new UpdateUserCommand(
        { userId: actor.userId, patch: { firstName: 'Alicia' } },
        actor,
      ),
    );
    expect(await events()).toHaveLength(2);
    expect((await events())[1].envelope.data).toEqual({
      userId: actor.userId,
      username: 'alice',
      displayName: 'Alicia Nguyen',
      profileVersion: 2,
    });
    await handler.execute(
      new UpdateUserCommand(
        { userId: actor.userId, patch: { email: 'new@example.test' } },
        actor,
      ),
    );
    expect(await events()).toHaveLength(2);
    expect(
      await connection
        .collection('users')
        .findOne({ keycloakUserId: actor.userId }),
    ).toMatchObject({ profileVersion: 2 });
  });

  it('emits on profile upsert and refreshed names, but not other profile fields', async () => {
    const { identity, account } = identityFixture();
    const handler = new UpdateMyProfileHandler(identity, repository, auth);
    await handler.execute(new UpdateMyProfileCommand({ locale: 'vi' }, actor));
    expect(await events()).toHaveLength(1);
    expect((await events())[0].envelope.data.profileVersion).toBe(1);
    await handler.execute(new UpdateMyProfileCommand({ locale: 'en' }, actor));
    expect(await events()).toHaveLength(1);
    expect(
      await connection
        .collection('users')
        .findOne({ keycloakUserId: actor.userId }),
    ).toMatchObject({ profileVersion: 1 });
    account.username = 'alice-renamed';
    await handler.execute(new UpdateMyProfileCommand({ locale: 'vi' }, actor));
    expect(await events()).toHaveLength(2);
    expect((await events())[1].envelope.data).toEqual({
      userId: actor.userId,
      username: 'alice-renamed',
      displayName: 'Alice Nguyen',
      profileVersion: 2,
    });
  });

  it('announces a self rename, and a retry repairs a failed local write', async () => {
    const { identity } = identityFixture();
    const handler = new UpdateMyProfileHandler(identity, repository, auth);
    await handler.execute(new UpdateMyProfileCommand({ locale: 'vi' }, actor));
    const command = new UpdateMyProfileCommand(
      { firstName: 'Alicia', lastName: 'Tran' },
      actor,
    );
    const failure = jest
      .spyOn(repository, 'update')
      .mockRejectedValueOnce(new Error('storage down'));
    await expect(handler.execute(command)).rejects.toThrow('storage down');
    expect(await events()).toHaveLength(1);
    failure.mockRestore();
    await handler.execute(command);
    expect((await events())[1].envelope.data).toEqual({
      userId: actor.userId,
      username: 'alice',
      displayName: 'Alicia Tran',
      profileVersion: 2,
    });
  });

  it('emits on seed-admin creation and refreshed names, with an idempotent repeat', async () => {
    const { identity, account } = identityFixture();
    const seeder = new AdminSeeder(identity, repository);
    const config = {
      username: 'alice',
      email: 'alice@example.test',
      password: 'temporary',
    };
    await expect(seeder.seed(config)).resolves.toEqual({
      userId: actor.userId,
      created: true,
    });
    expect(await events()).toHaveLength(1);
    expect((await events())[0].envelope.data.profileVersion).toBe(1);
    jest.spyOn(identity, 'findByUsername').mockResolvedValue(account);
    await expect(seeder.seed(config)).resolves.toEqual({
      userId: actor.userId,
      created: false,
    });
    expect(await events()).toHaveLength(1);
    account.lastName = 'Renamed';
    await seeder.seed(config);
    expect(await events()).toHaveLength(2);
    expect((await events())[1].envelope.data).toEqual({
      userId: actor.userId,
      username: 'alice',
      displayName: 'Alice Renamed',
      profileVersion: 2,
    });
  });

  it.each(['create-user', 'seed-admin'])(
    'publishes for the account already created when %s password setup fails',
    async (path) => {
      const { identity } = identityFixture();
      jest
        .spyOn(identity, 'setTemporaryPassword')
        .mockRejectedValue(new Error('password failed'));
      const operation =
        path === 'create-user'
          ? new CreateUserHandler(
              identity,
              auth,
              () => 'temporary',
              repository,
            ).execute(
              new CreateUserCommand(
                { username: 'alice', email: 'alice@example.test' },
                actor,
              ),
            )
          : new AdminSeeder(identity, repository).seed({
              username: 'alice',
              email: 'alice@example.test',
              password: 'temporary',
            });
      await expect(operation).rejects.toThrow();
      expect(await repository.findByUserId(actor.userId)).not.toBeNull();
      expect(await events()).toHaveLength(1);
    },
  );

  it('treats legacy users documents without profileVersion as 0 until their next name change', async () => {
    const now = new Date();
    await connection.collection('users').insertOne({
      keycloakUserId: actor.userId,
      username: names.username,
      displayName: names.displayName,
      createdAt: now,
      updatedAt: now,
    });

    const unchanged = await repository.update(
      actor.userId,
      { locale: 'vi' },
      names,
    );
    expect(unchanged.locale).toBe('vi');
    expect('profileVersion' in unchanged).toBe(false);
    expect(await events()).toHaveLength(0);
    const afterUnchanged = await connection
      .collection('users')
      .findOne({ keycloakUserId: actor.userId });
    expect(afterUnchanged).toMatchObject({ locale: 'vi' });
    expect(afterUnchanged?.profileVersion).toBeUndefined();

    await repository.update(
      actor.userId,
      {},
      { ...names, displayName: 'Alice Updated' },
    );
    expect(await events()).toHaveLength(1);
    expect((await events())[0].envelope.data).toEqual({
      userId: actor.userId,
      username: names.username,
      displayName: 'Alice Updated',
      profileVersion: 1,
    });
    expect(
      await connection
        .collection('users')
        .findOne({ keycloakUserId: actor.userId }),
    ).toMatchObject({ profileVersion: 1 });

    await repository.update(
      actor.userId,
      {},
      { username: 'alice-v2', displayName: 'Alice Updated' },
    );
    expect(await events()).toHaveLength(2);
    expect((await events())[1].envelope.data).toEqual({
      userId: actor.userId,
      username: 'alice-v2',
      displayName: 'Alice Updated',
      profileVersion: 2,
    });
    expect(
      await connection
        .collection('users')
        .findOne({ keycloakUserId: actor.userId }),
    ).toMatchObject({ profileVersion: 2 });
  });

  it('handles 20 concurrent unchanged-name updates without transactions or extra events', async () => {
    await repository.update(actor.userId, {}, names);
    expect(await events()).toHaveLength(1);

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        repository.update(
          actor.userId,
          { locale: index % 2 === 0 ? 'vi' : 'en' },
          names,
        ),
      ),
    );
    expect(results).toHaveLength(20);
    expect(results.every((item) => item.userId === actor.userId)).toBe(true);
    expect(await events()).toHaveLength(1);
    expect(
      await connection
        .collection('users')
        .findOne({ keycloakUserId: actor.userId }),
    ).toMatchObject({ profileVersion: 1 });
  });
});
