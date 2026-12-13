import {
  OUTBOX_COLLECTION,
  OutboxRelayService,
} from '@lib-infrastructure/events';
import { test } from '@jest/globals';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { profileEventImports } from './profile-events.fixture';
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { Transport, ClientProxyFactory } = require('@nestjs/microservices');
const { firstValueFrom, timeout } = require('rxjs');
const {
  DatabaseModule,
  getDatabaseConnectionToken,
} = require('@lib-infrastructure/database');
const {
  UserRepository,
} = require('../src/infrastructure/persistence/mongoose/user/user.repository.ts');
const {
  AuthorizationPolicy,
} = require('../src/application/security/authorization.policy.ts');
const {
  IdentityTcpModule,
} = require('../src/presentation/tcp/identity-tcp.module.ts');
const {
  IdentityCqrsHandlers,
} = require('../src/presentation/cqrs/identity.handlers.ts');
const {
  IDENTITY_PROVIDER,
  USER_REPOSITORY,
} = require('../src/bootstrap/tokens.ts');
const { CommandBus, QueryBus } = require('@nestjs/cqrs');
const Commands = require('../src/application/commands/identity.commands.ts');
const Queries = require('../src/application/queries/identity.queries.ts');

// Exercise real TCP controller/filter/use cases/domain/repository/MongoDB.
// Account lookup is a stub so management/Keycloak setup is outside this fixture.
test('profile policy over TCP and MongoDB', async () => {
  const issuer = 'profile-test-issuer';
  let enabled = true;
  let credential;
  let loggedOut;
  const identity = {
    setTemporaryPassword: async (id, value) => {
      credential = { id, value };
    },
    logout: async (id) => {
      loggedOut = id;
    },
    get: async (userId) => ({
      userId,
      username: userId,
      firstName: ' Alice ',
      lastName: ' Nguyen ',
      enabled,
      emailVerified: false,
    }),
  };
  const dbName = `profile_policy_test_${randomUUID().replaceAll('-', '')}`;
  class TestModule {}
  Module({
    imports: [
      ...profileEventImports,
      DatabaseModule.forRoot({
        uri:
          process.env.IDENTITY_TEST_MONGO_URI ??
          'mongodb://admin:admin123@localhost:27017/?authSource=admin',
        dbName,
      }),
      DatabaseModule.forFeature([UserRepository]),
      IdentityTcpModule,
    ],
    providers: [
      { provide: IDENTITY_PROVIDER, useValue: identity },
      { provide: USER_REPOSITORY, useExisting: UserRepository },
      {
        provide: AuthorizationPolicy,
        useValue: new AuthorizationPolicy(issuer),
      },
      ...IdentityCqrsHandlers,
    ],
  })(TestModule);
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const app = await NestFactory.createMicroservice(TestModule, {
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port },
    logger: false,
    abortOnError: false,
  });
  const connection = app.get(getDatabaseConnectionToken());
  const repository = app.get(UserRepository);
  const client = ClientProxyFactory.create({
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port },
  });
  const send = (pattern, payload = {}, actor = 'alice') =>
    firstValueFrom(
      client
        .send(pattern, {
          ...payload,
          user: { sub: actor, iss: issuer },
          requestId: randomUUID(),
        })
        .pipe(timeout(5000)),
    );
  try {
    process.env.RABBITMQ_URI = process.env.IDENTITY_TEST_RABBITMQ_URI;
    await app.listen();
    const reset = await send(
      'identity.users.resetPassword',
      { id: 'bob' },
      'admin',
    );
    assert.equal(reset.userId, 'bob');
    assert.equal(reset.sessionsRevoked, true);
    assert.equal(reset.temporaryPassword.length, 12);
    assert.deepEqual(credential, { id: 'bob', value: reset.temporaryPassword });
    assert.equal(loggedOut, 'bob');
    const row = await connection
      .collection(OUTBOX_COLLECTION)
      .findOne({ routingKey: 'user.password_reset' });
    assert.deepEqual(row.envelope.data, { userId: 'bob' });
    assert.equal(row.envelope.version, 1);
    assert.equal(row.envelope.actor.id, 'admin');
    assert.equal(row.envelope.activity.target.id, 'bob');
    assert.ok(!JSON.stringify(row).includes(reset.temporaryPassword));
    await app.get(OutboxRelayService).processBatch();
    assert.equal(
      (await connection.collection(OUTBOX_COLLECTION).findOne({ _id: row._id }))
        .status,
      'published',
    );
    const actor = { userId: 'alice', issuer: 'untrusted-issuer' };
    // Every registered adapter must be dispatchable and reject unauthenticated management.
    const blockedCommands = [
      new Commands.CreateUserCommand(
        { username: 'x', email: 'x@example.test' },
        actor,
      ),
      new Commands.UpdateUserCommand({ userId: 'alice', patch: {} }, actor),
      new Commands.SetUserStatusCommand(
        { userId: 'alice', enabled: false },
        actor,
      ),
      new Commands.ResetPasswordCommand({ userId: 'alice' }, actor),
    ];
    for (const command of blockedCommands) {
      await assert.rejects(
        app.get(CommandBus).execute(command),
        (error) => error.code === 'UNAUTHENTICATED',
      );
    }
    for (const query of [
      new Queries.GetUserQuery({ userId: 'alice' }, actor),
      new Queries.ListUsersQuery({ offset: 0, limit: 10 }, actor),
    ]) {
      await assert.rejects(
        app.get(QueryBus).execute(query),
        (error) => error.code === 'UNAUTHENTICATED',
      );
    }

    const missing = await send('identity.me.get');
    assert.equal(missing.profile, null);
    assert.equal(await repository.count(), 0);
    await assert.rejects(
      send('identity.me.get', { extra: true }),
      (error) => error.code === 'VALIDATION_ERROR' && error.statusCode === 400,
    );
    const queried = await app
      .get(QueryBus)
      .execute(new Queries.GetMeQuery({ userId: 'alice', issuer }));
    assert.equal(queried.profile, null);
    assert.equal(await repository.count(), 0);
    await send('identity.me.updateProfile', {
      locale: 'vi',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    const me = await send('identity.me.get');
    assert.equal(me.profile.locale, 'vi');
    const raw = await connection
      .collection('users')
      .findOne({ keycloakUserId: 'alice' });
    assert.equal(raw.username, 'alice');
    assert.equal(raw.displayName, 'Alice Nguyen');
    assert.equal('username' in me.profile, false);
    assert.equal('displayName' in me.profile, false);
    await app
      .get(CommandBus)
      .execute(
        new Commands.UpdateMyProfileCommand(
          { phoneNumber: '+84901234567' },
          { userId: 'alice', issuer },
        ),
      );
    assert.equal(
      (await repository.findByUserId('alice')).phoneNumber,
      '+84901234567',
    );
    await send('identity.me.updateProfile', {
      locale: 'vi',
      phoneNumber: undefined,
    });
    assert.equal(
      (await repository.findByUserId('alice')).phoneNumber,
      '+84901234567',
    );
    assert.equal(me.profile.userId, 'alice');
    assert.equal('_id' in me.profile, false);
    for (const input of [
      { timezone: 'Not/AZone' },
      { locale: 'not_a_locale' },
      { locale: null },
      { avatarUrl: 'javascript:alert(1)' },
      { userId: 'victim' },
      {},
    ]) {
      await assert.rejects(
        send('identity.me.updateProfile', input),
        (error) =>
          error.code === 'VALIDATION_ERROR' && error.statusCode === 400,
      );
    }
    assert.equal((await repository.findByUserId('alice')).locale, 'vi');
    assert.equal(await repository.count(), 1);
    enabled = false;
    await assert.rejects(
      send('identity.me.get', {}, 'disabled'),
      (error) => error.code === 'FORBIDDEN' && error.statusCode === 403,
    );
    await assert.rejects(
      send('identity.me.updateProfile', { locale: 'en' }, 'disabled'),
      (error) => error.code === 'FORBIDDEN' && error.statusCode === 403,
    );
    assert.equal(await repository.count({ keycloakUserId: 'disabled' }), 0);
    assert.equal((await repository.findByUserId('alice')).locale, 'vi');
    console.log(
      'PASS CQRS/TCP/MongoDB: all command/query adapters dispatch, queries do not create profiles, commands persist updates, safe 400/403 errors',
    );
  } finally {
    process.env.RABBITMQ_URI = '';
    client.close();
    try {
      await connection.dropDatabase();
    } finally {
      await app.close();
    }
  }
}, 180_000);
