import { OperationReceipts } from '../src/infrastructure/operation-receipts';
import type { ConsumedCommandEnvelope } from '@lib-infrastructure/events';
import { createTestIndexes } from '@lib-infrastructure/jest-preset/test-infra';
import { IDENTITY_TEST_INDEXES } from './index-specs';
import { OperationReceiptsModule } from '../src/infrastructure/operation-receipts';
import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CqrsModule } from '@nestjs/cqrs';
import {
  DatabaseModule,
  UnitOfWork,
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import {
  EventConsumeModule,
  EventPublishModule,
} from '@lib-infrastructure/events';
import {
  RabbitMQModule,
  RabbitMQService,
  startRabbitMQ,
} from '@lib-infrastructure/rabbitmq';
import { IDENTITY_PROVIDER, USER_REPOSITORY } from '../src/bootstrap/tokens';
import { UserRepository } from '../src/infrastructure/persistence/mongoose/user/user.repository';
import { UserStatusCommandsController } from '../src/presentation/commands/user-status.controller';
import { UserProfileUpdatedEvent } from '../src/infrastructure/events/user-profile-updated.event';
import {
  DisableUserResultEvent,
  EnableUserResultEvent,
} from '../src/infrastructure/events/user-status-result.events';
import {
  UserCreatedEvent,
  UserPasswordResetEvent,
  UserStatusChangedEvent,
} from '../src/infrastructure/events/user-status.events';

it('consumes both commands over RabbitMQ and commits correlated idempotent results to Mongo', async () => {
  const previous = process.env.SERVICE_NAME;
  process.env.SERVICE_NAME = 'w-identity';
  const queue = `identity-test-${randomUUID()}`;
  const account = {
    userId: 'user',
    username: 'user',
    enabled: true,
    emailVerified: false,
  };
  const identity = {
    get: jest.fn(async () => ({ ...account })),
    setEnabled: jest.fn(async (_: string, enabled: boolean) => {
      account.enabled = enabled;
    }),
    logout: jest.fn(async () => {}),
  };
  @Module({
    imports: [
      OperationReceiptsModule,
      CqrsModule.forRoot(),
      DatabaseModule.forRoot({
        uri: process.env.IDENTITY_TEST_MONGO_URI,
        dbName: `identity_command_${randomUUID().replaceAll('-', '')}`,
      }),
      DatabaseModule.forFeature([UserRepository]),
      RabbitMQModule.forRoot({
        uri: process.env.IDENTITY_TEST_RABBITMQ_URI,
        queue,
        exchange: `identity-events-${randomUUID()}`,
        retryDelaysMs: [],
      }),
      EventPublishModule.forRoot({ relay: { intervalMs: 60000 } }),
      EventPublishModule.forFeature([
        UserProfileUpdatedEvent,
        UserCreatedEvent,
        UserPasswordResetEvent,
        UserStatusChangedEvent,
        DisableUserResultEvent,
        EnableUserResultEvent,
      ]),
      EventConsumeModule.forRoot(),
    ],
    controllers: [UserStatusCommandsController],
    providers: [
      { provide: IDENTITY_PROVIDER, useValue: identity },
      { provide: USER_REPOSITORY, useExisting: UserRepository },
    ],
  })
  class TestApp {}
  const app = await NestFactory.create(TestApp, {
    logger: false,
    abortOnError: false,
  });
  let db: DatabaseConnection | undefined;
  try {
    await app.init();
    await startRabbitMQ(app);
    db = app.get(getDatabaseConnectionToken());
    await createTestIndexes(db, IDENTITY_TEST_INDEXES);
    const receiptIndexes = await db.collection('operation_receipts').indexes();
    expect(
      receiptIndexes.some(
        (idx) =>
          idx.name === 'operation_receipts_createdAt' &&
          idx.key?.createdAt === 1,
      ),
    ).toBe(true);
    const rabbit = app.get(RabbitMQService);
    const outbox = db.collection('event_outbox');
    let count = 0;
    for (const pattern of [
      'identity.disable_user',
      'identity.disable_user',
      'identity.enable_user',
      'identity.enable_user',
    ]) {
      await rabbit.publishCommand(
        {
          id: randomUUID(),
          pattern,
          version: 1,
          source: 'sender',
          target: 'w-identity',
          occurredAt: new Date().toISOString(),
          correlationId: 'workflow',
          causationId: '11111111-1111-4111-8111-111111111111',
          actor: { type: 'system', id: 'sender' },
          data: { userId: 'user', expiresAt: '2099-01-01T00:00:00.000Z' },
        },
        { queue },
      );
      count++;
      const deadline = Date.now() + 10000;
      while (
        (await outbox.countDocuments({
          routingKey: /identity\..*_user_result/,
        })) < count &&
        Date.now() < deadline
      )
        await new Promise((resolve) => setTimeout(resolve, 30));
      expect(
        await outbox.countDocuments({ routingKey: /identity\..*_user_result/ }),
      ).toBe(count);
    }
    const callsBeforeExpiry = identity.get.mock.calls.length;
    for (const pattern of ['identity.disable_user', 'identity.enable_user']) {
      await rabbit.publishCommand(
        {
          id: randomUUID(),
          pattern,
          version: 1,
          source: 'sender',
          target: 'w-identity',
          occurredAt: new Date().toISOString(),
          correlationId: 'expired-workflow',
          causationId: '11111111-1111-4111-8111-111111111111',
          actor: { type: 'system', id: 'sender' },
          data: { userId: 'user', expiresAt: '2000-01-01T00:00:00.000Z' },
        },
        { queue },
      );
    }
    const expiryDeadline = Date.now() + 10000;
    while (
      (await outbox.countDocuments({
        'envelope.correlationId': 'expired-workflow',
      })) < 2 &&
      Date.now() < expiryDeadline
    )
      await new Promise((resolve) => setTimeout(resolve, 30));
    const expired = await outbox
      .find({ 'envelope.correlationId': 'expired-workflow' })
      .toArray();
    expect(expired).toHaveLength(2);
    expect(
      expired.every(
        (row) =>
          row.envelope.data.ok === false &&
          row.envelope.data.error.code === 'EXPIRED' &&
          row.envelope.causationId === '11111111-1111-4111-8111-111111111111',
      ),
    ).toBe(true);
    expect(identity.get).toHaveBeenCalledTimes(callsBeforeExpiry);
    const results = await outbox
      .find({
        routingKey: /identity\..*_user_result/,
        'envelope.correlationId': 'workflow',
      })
      .sort({ createdAt: 1 })
      .toArray();
    expect(results.map((r) => r.envelope.data.alreadyDone)).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(
      results.every(
        (r) =>
          r.envelope.correlationId === 'workflow' &&
          r.envelope.causationId === '11111111-1111-4111-8111-111111111111',
      ),
    ).toBe(true);
    const sendCommand = (
      pattern: 'identity.disable_user' | 'identity.enable_user',
      correlationId: string,
      causationId: string,
      data: {
        userId: string;
        operationKey?: string;
        expiresAt?: string;
        cancelsOperationKey?: string;
      },
    ) =>
      rabbit.publishCommand(
        {
          id: randomUUID(),
          pattern,
          version: 1,
          source: 'sender',
          target: 'w-identity',
          occurredAt: new Date().toISOString(),
          correlationId,
          causationId,
          actor: { type: 'system', id: 'sender' },
          data,
        },
        { queue },
      );
    const waitForResultCount = async (
      pattern: 'identity.disable_user' | 'identity.enable_user',
      correlationId: string,
      expected: number,
    ) => {
      const deadline = Date.now() + 10000;
      while (
        (await outbox.countDocuments({
          routingKey: `${pattern}_result`,
          'envelope.correlationId': correlationId,
        })) < expected &&
        Date.now() < deadline
      )
        await new Promise((resolve) => setTimeout(resolve, 30));
    };

    // 1. Replay after a lost result (valid expiresAt) and replay after expiry without re-calling Keycloak.
    const lostBaseline = {
      get: identity.get.mock.calls.length,
      setEnabled: identity.setEnabled.mock.calls.length,
      logout: identity.logout.mock.calls.length,
      statusChanged: await outbox.countDocuments({
        routingKey: 'user.status_changed',
      }),
    };
    const c1 = randomUUID();
    const c2 = randomUUID();
    const c3 = randomUUID();
    await sendCommand('identity.disable_user', 'lost-disable-workflow', c1, {
      userId: 'user',
      operationKey: 'lost-disable',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    await waitForResultCount(
      'identity.disable_user',
      'lost-disable-workflow',
      1,
    );
    expect(account.enabled).toBe(false);
    await sendCommand('identity.disable_user', 'lost-disable-workflow', c2, {
      userId: 'user',
      operationKey: 'lost-disable',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    await waitForResultCount(
      'identity.disable_user',
      'lost-disable-workflow',
      2,
    );
    await sendCommand('identity.disable_user', 'lost-disable-workflow', c3, {
      userId: 'user',
      operationKey: 'lost-disable',
      expiresAt: '2000-01-01T00:00:00.000Z',
    });
    await waitForResultCount(
      'identity.disable_user',
      'lost-disable-workflow',
      3,
    );
    const lostResults = await outbox
      .find({
        routingKey: 'identity.disable_user_result',
        'envelope.correlationId': 'lost-disable-workflow',
      })
      .sort({ createdAt: 1 })
      .toArray();
    expect(lostResults).toHaveLength(3);
    expect(lostResults.map((row) => row.envelope.data)).toEqual(
      Array(3).fill({ ok: true, alreadyDone: false, previousStatus: 'active' }),
    );
    expect(lostResults.map((row) => row.envelope.causationId)).toEqual([
      c1,
      c2,
      c3,
    ]);
    expect(identity.get.mock.calls.length).toBeGreaterThan(lostBaseline.get);
    expect(identity.setEnabled).toHaveBeenCalledTimes(
      lostBaseline.setEnabled + 1,
    );
    expect(identity.logout).toHaveBeenCalledTimes(lostBaseline.logout + 1);
    expect(
      await outbox.countDocuments({ routingKey: 'user.status_changed' }),
    ).toBe(lostBaseline.statusChanged + 1);
    expect(
      await db
        .collection('operation_receipts')
        .findOne({ _id: 'lost-disable' as never }),
    ).toMatchObject({
      _id: 'lost-disable',
      operationKey: 'lost-disable',
      command: 'identity.disable_user',
      resultPayload: {
        ok: true,
        alreadyDone: false,
        previousStatus: 'active',
      },
      createdAt: expect.any(Date),
    });

    // 2. An expired enable permanently fences the operation, including a later valid attempt.
    const enableExpiryBaseline = {
      get: identity.get.mock.calls.length,
      setEnabled: identity.setEnabled.mock.calls.length,
      logout: identity.logout.mock.calls.length,
      statusChanged: await outbox.countDocuments({
        routingKey: 'user.status_changed',
      }),
    };
    const e1 = randomUUID();
    const e2 = randomUUID();
    const e3 = randomUUID();
    await sendCommand('identity.enable_user', 'enable-expiry-workflow', e1, {
      userId: 'user',
      operationKey: 'enable-after-expiry',
      expiresAt: '2000-01-01T00:00:00.000Z',
    });
    await waitForResultCount(
      'identity.enable_user',
      'enable-expiry-workflow',
      1,
    );
    expect(
      await outbox.findOne({
        routingKey: 'identity.enable_user_result',
        'envelope.correlationId': 'enable-expiry-workflow',
        'envelope.causationId': e1,
      }),
    ).toMatchObject({
      envelope: { data: { ok: false, error: { code: 'EXPIRED' } } },
    });
    expect(account.enabled).toBe(false);
    expect(identity.get).toHaveBeenCalledTimes(enableExpiryBaseline.get);
    expect(
      await db
        .collection('operation_receipts')
        .findOne({ _id: 'enable-after-expiry' as never }),
    ).toMatchObject({
      state: 'done',
      resultPayload: { ok: false, error: { code: 'EXPIRED' } },
    });

    await sendCommand('identity.enable_user', 'enable-expiry-workflow', e2, {
      userId: 'user',
      operationKey: 'enable-after-expiry',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    await waitForResultCount(
      'identity.enable_user',
      'enable-expiry-workflow',
      2,
    );
    expect(account.enabled).toBe(false);
    await sendCommand('identity.enable_user', 'enable-expiry-workflow', e3, {
      userId: 'user',
      operationKey: 'enable-after-expiry',
      expiresAt: '2000-01-01T00:00:00.000Z',
    });
    await waitForResultCount(
      'identity.enable_user',
      'enable-expiry-workflow',
      3,
    );
    expect(
      await outbox.findOne({
        routingKey: 'identity.enable_user_result',
        'envelope.correlationId': 'enable-expiry-workflow',
        'envelope.causationId': e2,
      }),
    ).toMatchObject({
      envelope: { data: { ok: false, error: { code: 'EXPIRED' } } },
    });
    expect(
      await outbox.findOne({
        routingKey: 'identity.enable_user_result',
        'envelope.correlationId': 'enable-expiry-workflow',
        'envelope.causationId': e3,
      }),
    ).toMatchObject({
      envelope: { data: { ok: false, error: { code: 'EXPIRED' } } },
    });
    expect(identity.get).toHaveBeenCalledTimes(enableExpiryBaseline.get);
    expect(identity.setEnabled).toHaveBeenCalledTimes(
      enableExpiryBaseline.setEnabled,
    );
    expect(identity.logout).toHaveBeenCalledTimes(enableExpiryBaseline.logout);
    expect(
      await outbox.countDocuments({ routingKey: 'user.status_changed' }),
    ).toBe(enableExpiryBaseline.statusChanged);

    await sendCommand('identity.enable_user', 'fresh-enable', randomUUID(), {
      userId: 'user',
      operationKey: 'fresh-enable',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    await waitForResultCount('identity.enable_user', 'fresh-enable', 1);
    expect(account.enabled).toBe(true);

    // 3. Concurrent duplicate disable attempts plus expired replay execute Keycloak once.
    const disableConcurrentBaseline = {
      get: identity.get.mock.calls.length,
      setEnabled: identity.setEnabled.mock.calls.length,
      logout: identity.logout.mock.calls.length,
      statusChanged: await outbox.countDocuments({
        routingKey: 'user.status_changed',
      }),
    };
    const sendReceipt = (expiresAt: string) =>
      sendCommand('identity.disable_user', 'receipt-workflow', randomUUID(), {
        userId: 'user',
        operationKey: 'receipt-disable',
        expiresAt,
      });
    await Promise.all([
      sendReceipt('2099-01-01T00:00:00.000Z'),
      sendReceipt('2099-01-01T00:00:00.000Z'),
    ]);
    await waitForResultCount('identity.disable_user', 'receipt-workflow', 2);
    await sendReceipt('2000-01-01T00:00:00.000Z');
    await waitForResultCount('identity.disable_user', 'receipt-workflow', 3);
    const replayed = await outbox
      .find({
        routingKey: 'identity.disable_user_result',
        'envelope.correlationId': 'receipt-workflow',
      })
      .toArray();
    expect(replayed).toHaveLength(3);
    expect(replayed.map((row) => row.envelope.data)).toEqual(
      Array(3).fill({ ok: true, alreadyDone: false, previousStatus: 'active' }),
    );
    expect(new Set(replayed.map((row) => row.envelope.causationId)).size).toBe(
      3,
    );
    expect(account.enabled).toBe(false);
    expect(identity.get.mock.calls.length).toBeGreaterThan(
      disableConcurrentBaseline.get,
    );
    expect(identity.setEnabled).toHaveBeenCalledTimes(
      disableConcurrentBaseline.setEnabled + 1,
    );
    expect(identity.logout).toHaveBeenCalledTimes(
      disableConcurrentBaseline.logout + 1,
    );
    expect(
      await outbox.countDocuments({ routingKey: 'user.status_changed' }),
    ).toBe(disableConcurrentBaseline.statusChanged + 1);

    // 4. Concurrent duplicate enable attempts plus expired replay execute Keycloak once.
    const enableConcurrentBaseline = {
      get: identity.get.mock.calls.length,
      setEnabled: identity.setEnabled.mock.calls.length,
      logout: identity.logout.mock.calls.length,
      statusChanged: await outbox.countDocuments({
        routingKey: 'user.status_changed',
      }),
    };
    const sendEnableReceipt = (expiresAt: string) =>
      sendCommand(
        'identity.enable_user',
        'receipt-enable-workflow',
        randomUUID(),
        {
          userId: 'user',
          operationKey: 'receipt-enable',
          expiresAt,
        },
      );
    await Promise.all([
      sendEnableReceipt('2099-01-01T00:00:00.000Z'),
      sendEnableReceipt('2099-01-01T00:00:00.000Z'),
    ]);
    await waitForResultCount(
      'identity.enable_user',
      'receipt-enable-workflow',
      2,
    );
    await sendEnableReceipt('2000-01-01T00:00:00.000Z');
    await waitForResultCount(
      'identity.enable_user',
      'receipt-enable-workflow',
      3,
    );
    const replayedEnable = await outbox
      .find({
        routingKey: 'identity.enable_user_result',
        'envelope.correlationId': 'receipt-enable-workflow',
      })
      .toArray();
    expect(replayedEnable).toHaveLength(3);
    expect(replayedEnable.map((row) => row.envelope.data)).toEqual(
      Array(3).fill({ ok: true, alreadyDone: false }),
    );
    expect(
      new Set(replayedEnable.map((row) => row.envelope.causationId)).size,
    ).toBe(3);
    expect(account.enabled).toBe(true);
    expect(identity.get.mock.calls.length).toBeGreaterThan(
      enableConcurrentBaseline.get,
    );
    expect(identity.setEnabled).toHaveBeenCalledTimes(
      enableConcurrentBaseline.setEnabled + 1,
    );
    expect(identity.logout).toHaveBeenCalledTimes(
      enableConcurrentBaseline.logout,
    );
    expect(
      await outbox.countDocuments({ routingKey: 'user.status_changed' }),
    ).toBe(enableConcurrentBaseline.statusChanged + 1);
    expect(
      await db
        .collection('operation_receipts')
        .findOne({ _id: 'receipt-enable' as never }),
    ).toMatchObject({
      _id: 'receipt-enable',
      operationKey: 'receipt-enable',
      command: 'identity.enable_user',
      resultPayload: { ok: true, alreadyDone: false },
      createdAt: expect.any(Date),
    });

    const uow = app.get(UnitOfWork);
    const receipts = app.get(OperationReceipts);
    const controller = app.get(UserStatusCommandsController);
    for (const method of ['disable', 'enable'] as const) {
      const enabled = method === 'enable';
      account.enabled = !enabled;
      const operationKey = `mongo-failure-${method}`;
      await db.db!.command({
        collMod: 'users',
        validator: {
          $nor: [
            { keycloakUserId: 'user', status: enabled ? 'active' : 'disabled' },
          ],
        },
      });
      const envelope = {
        data: {
          userId: 'user',
          operationKey,
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
        correlationId: operationKey,
        causationId: randomUUID(),
      } as ConsumedCommandEnvelope<{
        userId: string;
        operationKey: string;
        expiresAt: string;
      }>;
      try {
        await expect(
          uow.run(() => controller[method](envelope)),
        ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      } finally {
        await db.db!.command({ collMod: 'users', validator: {} });
      }
      expect(account.enabled).toBe(enabled);
      expect(
        await db
          .collection('operation_receipts')
          .findOne({ _id: operationKey as never }),
      ).toMatchObject({
        state: 'pending',
        previousStatus: enabled ? 'disabled' : 'active',
      });
      expect(
        await outbox.countDocuments({ 'envelope.correlationId': operationKey }),
      ).toBe(0);
      await db
        .collection('operation_receipts')
        .updateOne(
          { _id: operationKey as never },
          { $set: { leaseUntil: new Date(0) } },
        );
      await sendCommand(`identity.${method}_user`, operationKey, randomUUID(), {
        userId: 'user',
        operationKey,
        expiresAt: '2000-01-01T00:00:00.000Z',
      });
      await waitForResultCount(`identity.${method}_user`, operationKey, 1);
      expect(
        await outbox.findOne({
          routingKey: /identity\..*_user_result/,
          'envelope.correlationId': operationKey,
        }),
      ).toMatchObject({ envelope: { data: { ok: true, alreadyDone: false } } });
      expect(
        await db
          .collection('operation_receipts')
          .findOne({ _id: operationKey as never }),
      ).toMatchObject({ state: 'done', resultPayload: { alreadyDone: false } });
    }

    account.enabled = true;
    identity.logout.mockRejectedValueOnce(new Error('Injected logout failure'));
    await expect(
      uow.run(() =>
        controller.disable({
          data: { userId: 'user', operationKey: 'logout-failure' },
          correlationId: 'logout-failure',
          causationId: randomUUID(),
        } as never),
      ),
    ).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED_SESSION_FAILED' });
    expect(account.enabled).toBe(false);
    expect(
      await db
        .collection('operation_receipts')
        .findOne({ _id: 'logout-failure' as never }),
    ).toMatchObject({ state: 'pending', previousStatus: 'active' });
    await db
      .collection('operation_receipts')
      .updateOne(
        { _id: 'logout-failure' as never },
        { $set: { leaseUntil: new Date(0) } },
      );
    await sendCommand('identity.disable_user', 'logout-failure', randomUUID(), {
      userId: 'user',
      operationKey: 'logout-failure',
      expiresAt: '2000-01-01T00:00:00.000Z',
    });
    await waitForResultCount('identity.disable_user', 'logout-failure', 1);
    expect(
      await outbox.findOne({
        routingKey: 'identity.disable_user_result',
        'envelope.correlationId': 'logout-failure',
      }),
    ).toMatchObject({
      envelope: {
        data: { ok: true, alreadyDone: false, previousStatus: 'active' },
      },
    });

    // An older transaction has read the missing receipt and changed a profile.
    // The EXPIRED receipt wins before that transaction tries to insert its receipt.
    for (const method of ['disable', 'enable'] as const) {
      const operationKey = `expired-race-${method}`;
      const session = await db.startSession();
      try {
        await db
          .collection('users')
          .insertOne({ keycloakUserId: operationKey, status: 'active' });
        session.startTransaction();
        expect(
          await db
            .collection('operation_receipts')
            .findOne({ _id: operationKey as never }, { session }),
        ).toBeNull();
        await db
          .collection('users')
          .updateOne(
            { keycloakUserId: operationKey },
            { $set: { status: 'disabled' } },
            { session },
          );
        await sendCommand(
          `identity.${method}_user`,
          operationKey,
          randomUUID(),
          {
            userId: 'user',
            operationKey,
            expiresAt: '2000-01-01T00:00:00.000Z',
          },
        );
        await waitForResultCount(`identity.${method}_user`, operationKey, 1);
        expect(
          await outbox.findOne({
            routingKey: /identity\..*_user_result/,
            'envelope.correlationId': operationKey,
          }),
        ).toMatchObject({
          envelope: { data: { ok: false, error: { code: 'EXPIRED' } } },
        });
        const conflict = await db
          .collection('operation_receipts')
          .insertOne(
            {
              _id: operationKey as never,
              operationKey,
              command: `identity.${method}_user`,
              resultPayload: { ok: true },
            },
            { session },
          )
          .catch((error: { code?: number }) => error);
        expect([11000, 112]).toContain((conflict as { code?: number }).code);
        if (session.inTransaction()) await session.abortTransaction();
        expect(
          await db
            .collection('users')
            .findOne({ keycloakUserId: operationKey }),
        ).toMatchObject({ status: 'active' });
        expect(
          await receipts.prepare(
            operationKey,
            `identity.${method}_user`,
            undefined,
            async () => 'active',
          ),
        ).toMatchObject({
          state: 'done',
          resultPayload: { error: { code: 'EXPIRED' } },
        });
      } finally {
        if (session.inTransaction()) await session.abortTransaction();
        await session.endSession();
      }
    }

    // Cancellation before the forward delivery creates a permanent tombstone.
    await sendCommand('identity.enable_user', 'cancel-missing', randomUUID(), {
      userId: 'user',
      operationKey: 'cancel-missing',
      cancelsOperationKey: 'late-disable',
    });
    await waitForResultCount('identity.enable_user', 'cancel-missing', 1);
    expect(account.enabled).toBe(false);
    expect(
      await db
        .collection('operation_receipts')
        .findOne({ _id: 'late-disable' as never }),
    ).toMatchObject({ state: 'cancelled' });
    const mutationsBeforeRedrive = identity.setEnabled.mock.calls.length;
    await sendCommand('identity.disable_user', 'late-disable', randomUUID(), {
      userId: 'user',
      operationKey: 'late-disable',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    await waitForResultCount('identity.disable_user', 'late-disable', 1);
    expect(
      await outbox.findOne({
        routingKey: 'identity.disable_user_result',
        'envelope.correlationId': 'late-disable',
      }),
    ).toMatchObject({
      envelope: { data: { ok: false, error: { code: 'CANCELLED' } } },
    });
    expect(identity.setEnabled).toHaveBeenCalledTimes(mutationsBeforeRedrive);
    expect(account.enabled).toBe(false);

    await uow.run(() =>
      controller.enable({
        data: { userId: 'user' },
        correlationId: 'admin-enable',
        causationId: randomUUID(),
      } as never),
    );
    expect(account.enabled).toBe(true);

    for (const expireMidFlight of [false, true]) {
      const forwardKey = expireMidFlight
        ? 'expired-in-flight'
        : 'live-in-flight';
      const compensationKey = `cancel-${forwardKey}`;
      let release!: () => void;
      let started!: () => void;
      const inFlight = new Promise<void>((resolve) => {
        started = resolve;
      });
      const resumeCall = new Promise<void>((resolve) => {
        release = resolve;
      });
      identity.setEnabled.mockImplementationOnce(async (_userId, enabled) => {
        account.enabled = enabled;
        started();
        await resumeCall;
      });
      const owner = randomUUID();
      const forward = uow.run(() =>
        controller.disable({
          id: owner,
          correlationId: forwardKey,
          causationId: owner,
          data: { userId: 'user', operationKey: forwardKey },
        } as never),
      );
      // Attach immediately so a failed assertion cannot leave an unhandled rejection.
      const settledForward = forward.then(
        () => undefined,
        (error) => error,
      );
      try {
        await inFlight;
        expect(account.enabled).toBe(false);
        const intent = await db
          .collection('operation_receipts')
          .findOne({ _id: forwardKey as never });
        expect(intent).toMatchObject({
          state: 'pending',
          leaseOwner: owner,
          leaseUntil: expect.any(Date),
        });
        expect(intent!.leaseUntil.getTime()).toBeGreaterThan(Date.now());
        await sendCommand(
          'identity.enable_user',
          compensationKey,
          randomUUID(),
          {
            userId: 'user',
            operationKey: compensationKey,
            cancelsOperationKey: forwardKey,
          },
        );
        await waitForResultCount('identity.enable_user', compensationKey, 1);
        expect(
          await outbox.findOne({
            routingKey: 'identity.enable_user_result',
            'envelope.correlationId': compensationKey,
          }),
        ).toMatchObject({
          envelope: { data: { ok: false, error: { code: 'BUSY_RETRY' } } },
        });
        expect(
          await db
            .collection('operation_receipts')
            .findOne({ _id: compensationKey as never }),
        ).toBeNull();
        expect(account.enabled).toBe(false);
        if (expireMidFlight) {
          await db
            .collection('operation_receipts')
            .updateOne(
              { _id: forwardKey as never },
              { $set: { leaseUntil: new Date(0) } },
            );
        } else {
          release();
          expect(await settledForward).toBeUndefined();
          expect(
            await db
              .collection('operation_receipts')
              .findOne({ _id: forwardKey as never }),
          ).toMatchObject({ state: 'done' });
        }
        await sendCommand(
          'identity.enable_user',
          compensationKey,
          randomUUID(),
          {
            userId: 'user',
            operationKey: compensationKey,
            cancelsOperationKey: forwardKey,
          },
        );
        await waitForResultCount('identity.enable_user', compensationKey, 2);
        const results = await outbox
          .find({
            routingKey: 'identity.enable_user_result',
            'envelope.correlationId': compensationKey,
          })
          .toArray();
        expect(
          results.filter((row) => row.envelope.data.ok === true),
        ).toHaveLength(1);
        expect(account.enabled).toBe(!expireMidFlight);
        if (expireMidFlight)
          expect(
            results.find((row) => row.envelope.data.ok === true)?.envelope.data,
          ).toMatchObject({
            enabled: false,
            reason: 'AMBIGUOUS_PENDING',
            skipped: 'AMBIGUOUS_PENDING',
          });
        if (expireMidFlight) {
          expect(
            await db
              .collection('operation_receipts')
              .findOne({ _id: forwardKey as never }),
          ).toMatchObject({ state: 'cancelled' });
          // An old finalizer must neither overwrite the cancellation nor commit its state/result.
          await expect(
            uow.run(() => receipts.finish(forwardKey, { ok: true }, owner)),
          ).rejects.toMatchObject({
            errorLabels: ['TransientTransactionError'],
          });
          release();
          const error = await settledForward;
          if (error)
            expect(error).toMatchObject({ code: 'OPERATION_UNCERTAIN' });
          expect(
            await db
              .collection('operation_receipts')
              .findOne({ _id: forwardKey as never }),
          ).toMatchObject({
            state: 'cancelled',
            resultPayload: { error: { code: 'CANCELLED' } },
          });
          const before = identity.setEnabled.mock.calls.length;
          await sendCommand(
            'identity.disable_user',
            `${forwardKey}-redrive`,
            randomUUID(),
            { userId: 'user', operationKey: forwardKey },
          );
          await waitForResultCount(
            'identity.disable_user',
            `${forwardKey}-redrive`,
            1,
          );
          expect(
            await outbox.findOne({
              routingKey: 'identity.disable_user_result',
              'envelope.correlationId': `${forwardKey}-redrive`,
            }),
          ).toMatchObject({
            envelope: { data: { ok: false, error: { code: 'CANCELLED' } } },
          });
          expect(identity.setEnabled).toHaveBeenCalledTimes(before);
          expect(account.enabled).toBe(!expireMidFlight);
        }
        expect(
          await db.collection('users').findOne({ keycloakUserId: 'user' }),
        ).toMatchObject({ status: 'active' });
      } finally {
        release();
        await settledForward;
      }
    }

    for (const scenario of [
      {
        name: 'missing-owner',
        forward: undefined,
        enabled: false,
        reason: 'FORWARD_NOT_STARTED',
      },
      {
        name: 'already-disabled-owner',
        forward: {
          state: 'done',
          resultPayload: {
            ok: true,
            alreadyDone: true,
            previousStatus: 'disabled',
          },
        },
        enabled: false,
        reason: 'FORWARD_ALREADY_DISABLED',
      },
      {
        name: 'failed-owner',
        forward: {
          state: 'done',
          resultPayload: { ok: false, error: { code: 'USER_NOT_FOUND' } },
        },
        enabled: false,
        reason: 'FORWARD_NOT_CHANGED',
      },
      {
        name: 'expired-owner',
        forward: {
          state: 'done',
          resultPayload: { ok: false, error: { code: 'EXPIRED' } },
        },
        enabled: false,
        reason: 'FORWARD_NOT_CHANGED',
      },
      {
        name: 'ambiguous-owner',
        forward: {
          state: 'pending',
          previousStatus: 'active',
          leaseUntil: new Date(0),
        },
        enabled: false,
        reason: 'AMBIGUOUS_PENDING',
      },
      {
        name: 'changed-owner',
        forward: {
          state: 'done',
          resultPayload: {
            ok: true,
            alreadyDone: false,
            previousStatus: 'active',
          },
        },
        enabled: true,
        reason: 'FORWARD_CHANGED',
      },
      {
        name: 'cancelled-owner',
        forward: {
          state: 'cancelled',
          cancellationResult: {
            ok: true,
            enabled: true,
            reason: 'FORWARD_CHANGED',
          },
        },
        enabled: true,
        reason: 'FORWARD_CHANGED',
      },
    ]) {
      const forwardKey = scenario.name;
      const compensationKey = `compensate-${forwardKey}`;
      // An administrator owns this disabled state unless a completed forward proves otherwise.
      account.enabled = false;
      if (scenario.forward)
        await db
          .collection('operation_receipts')
          .insertOne({
            _id: forwardKey as never,
            operationKey: forwardKey,
            command: 'identity.disable_user',
            ...scenario.forward,
            createdAt: new Date(),
          });
      const mutations = identity.setEnabled.mock.calls.length;
      const reads = identity.get.mock.calls.length;
      if (scenario.name === 'changed-owner') {
        // Simulate an overwrite before verify-read; compensation must re-apply enable.
        identity.setEnabled.mockImplementationOnce(async () => {
          account.enabled = false;
        });
      }
      await sendCommand('identity.enable_user', compensationKey, randomUUID(), {
        userId: 'user',
        operationKey: compensationKey,
        cancelsOperationKey: forwardKey,
      });
      await waitForResultCount('identity.enable_user', compensationKey, 1);
      const result = await outbox.findOne({
        routingKey: 'identity.enable_user_result',
        'envelope.correlationId': compensationKey,
      });
      expect(result?.envelope.data).toMatchObject({
        ok: true,
        enabled: scenario.enabled,
        reason: scenario.reason,
      });
      if (scenario.reason === 'AMBIGUOUS_PENDING')
        expect(result?.envelope.data.skipped).toBe('AMBIGUOUS_PENDING');
      else expect(result?.envelope.data.skipped).toBeUndefined();
      expect(
        await db
          .collection('operation_receipts')
          .findOne({ _id: forwardKey as never }),
      ).toMatchObject({
        state: 'cancelled',
        cancellationResult: result?.envelope.data,
      });
      if (scenario.name === 'changed-owner') {
        expect(account.enabled).toBe(true);
        expect(identity.setEnabled).toHaveBeenCalledTimes(mutations + 2);
      } else {
        expect(account.enabled).toBe(false);
        expect(identity.setEnabled).toHaveBeenCalledTimes(mutations);
        expect(identity.get).toHaveBeenCalledTimes(reads);
      }
      // Another administrator disables the account after the first cancellation decision.
      account.enabled = false;
      const beforeReplay = identity.setEnabled.mock.calls.length;
      const readsBeforeReplay = identity.get.mock.calls.length;
      await sendCommand(
        'identity.enable_user',
        `${compensationKey}-replay`,
        randomUUID(),
        {
          userId: 'user',
          operationKey: `${compensationKey}-new-key`,
          cancelsOperationKey: forwardKey,
        },
      );
      await waitForResultCount(
        'identity.enable_user',
        `${compensationKey}-replay`,
        1,
      );
      const replay = await outbox.findOne({
        routingKey: 'identity.enable_user_result',
        'envelope.correlationId': `${compensationKey}-replay`,
      });
      expect(replay?.envelope.data).toEqual(result?.envelope.data);
      expect(identity.setEnabled).toHaveBeenCalledTimes(beforeReplay);
      expect(identity.get).toHaveBeenCalledTimes(readsBeforeReplay);
      expect(account.enabled).toBe(false);
      if (!scenario.forward) {
        await sendCommand(
          'identity.disable_user',
          `${forwardKey}-late`,
          randomUUID(),
          { userId: 'user', operationKey: forwardKey },
        );
        await waitForResultCount(
          'identity.disable_user',
          `${forwardKey}-late`,
          1,
        );
        expect(identity.setEnabled).toHaveBeenCalledTimes(beforeReplay);
        expect(account.enabled).toBe(false);
      }
    }

    // The server keeps processing after the client has timed out, but within its transaction bound.
    await uow.run(() =>
      controller.enable({
        data: { userId: 'user' },
        correlationId: 'delay-setup',
        causationId: randomUUID(),
      } as never),
    );
    const clientTimeoutMs = Number(process.env.KEYCLOAK_TIMEOUT_MS ?? 3000);
    const serverDelayMs = clientTimeoutMs + 200;
    expect(serverDelayMs).toBeLessThan(300_000);
    let serverWrite!: Promise<void>;
    identity.setEnabled.mockImplementationOnce(async (_id, enabled) => {
      serverWrite = new Promise<void>((resolve) =>
        setTimeout(() => {
          account.enabled = enabled;
          resolve();
        }, serverDelayMs),
      );
      await new Promise<void>((_resolve, reject) =>
        setTimeout(
          () =>
            reject(
              new Error('Client timeout; server transaction still running'),
            ),
          clientTimeoutMs,
        ),
      );
    });
    await expect(
      uow.run(() =>
        controller.disable({
          id: 'delayed-owner',
          data: { userId: 'user', operationKey: 'delayed-server-disable' },
          correlationId: 'delayed-server-disable',
          causationId: 'delayed-owner',
        } as never),
      ),
    ).rejects.toThrow('Client timeout');
    await sendCommand(
      'identity.enable_user',
      'delayed-server-compensation',
      randomUUID(),
      {
        userId: 'user',
        operationKey: 'delayed-server-enable',
        cancelsOperationKey: 'delayed-server-disable',
      },
    );
    await waitForResultCount(
      'identity.enable_user',
      'delayed-server-compensation',
      1,
    );
    expect(
      await outbox.findOne({
        routingKey: 'identity.enable_user_result',
        'envelope.correlationId': 'delayed-server-compensation',
      }),
    ).toMatchObject({
      envelope: { data: { ok: false, error: { code: 'BUSY_RETRY' } } },
    });
    await serverWrite;
    expect(account.enabled).toBe(false);
    // Advance the persisted lease after the delayed server write to avoid a seven-minute test wait.
    await db
      .collection('operation_receipts')
      .updateOne(
        { _id: 'delayed-server-disable' as never },
        { $set: { leaseUntil: new Date(0) } },
      );
    // Reconcile the forward to a definite receipt before cancellation may own an enable.
    await sendCommand(
      'identity.disable_user',
      'delayed-server-reconcile',
      randomUUID(),
      { userId: 'user', operationKey: 'delayed-server-disable' },
    );
    await waitForResultCount(
      'identity.disable_user',
      'delayed-server-reconcile',
      1,
    );
    expect(
      await db
        .collection('operation_receipts')
        .findOne({ _id: 'delayed-server-disable' as never }),
    ).toMatchObject({
      state: 'done',
      resultPayload: { ok: true, alreadyDone: false },
    });
    await sendCommand(
      'identity.enable_user',
      'delayed-server-compensation',
      randomUUID(),
      {
        userId: 'user',
        operationKey: 'delayed-server-enable',
        cancelsOperationKey: 'delayed-server-disable',
      },
    );
    await waitForResultCount(
      'identity.enable_user',
      'delayed-server-compensation',
      2,
    );
    expect(
      await outbox.countDocuments({
        routingKey: 'identity.enable_user_result',
        'envelope.correlationId': 'delayed-server-compensation',
        'envelope.data.enabled': true,
      }),
    ).toBe(1);
    expect(account.enabled).toBe(true);
  } finally {
    if (db) await db.dropDatabase();
    await app.close();
    if (previous === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previous;
  }
}, 30000);
