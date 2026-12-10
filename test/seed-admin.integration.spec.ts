import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import {
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import {
  EventRegistry,
  OUTBOX_COLLECTION,
  OutboxRelayService,
} from '@lib-infrastructure/events';
import { AdminSeeder } from '../src/bootstrap/admin.seeder';
import { IDENTITY_PROVIDER } from '../src/bootstrap/tokens';
import type { IdentityProviderPort } from '../src/application/ports/identity-provider.port';
import type { UserAccount } from '../src/domain/models/user-account';
import {
  DEFAULT_SEED_SERVICE_NAME,
  createSeedAdminModule,
} from '../src/seed-admin';

function restoreEnv(snapshot: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe('seed-admin bootstrap defaults and outbox relay opt-in', () => {
  const keys = [
    'SERVICE_NAME',
    'SEED_ADMIN_RELAY_OUTBOX',
    'RABBITMQ_URI',
    'RABBITMQ_EXCHANGE',
    'MONGODB_URI',
    'KEYCLOAK_URL',
    'KEYCLOAK_REALM',
    'KEYCLOAK_CLIENT_ID',
    'KEYCLOAK_CLIENT_SECRET',
  ] as const;

  let envSnapshot: Record<string, string | undefined>;

  beforeEach(() => {
    envSnapshot = Object.fromEntries(
      keys.map((key) => [key, process.env[key]]),
    );
  });

  afterEach(() => {
    restoreEnv(envSnapshot);
  });

  it('defaults SERVICE_NAME to w-identity and leaves outbox relay disabled by default', async () => {
    const dbName = `identity_seed_admin_${randomUUID().replaceAll('-', '')}`;
    const mongoUrl = new URL(process.env.IDENTITY_TEST_MONGO_URI!);
    mongoUrl.pathname = `/${dbName}`;

    delete process.env.SERVICE_NAME;
    delete process.env.SEED_ADMIN_RELAY_OUTBOX;
    process.env.RABBITMQ_URI = 'amqp://guest:guest@127.0.0.1:1';
    process.env.MONGODB_URI = mongoUrl.toString();
    process.env.KEYCLOAK_URL = 'http://127.0.0.1:8080';
    process.env.KEYCLOAK_REALM = 'pm';
    process.env.KEYCLOAK_CLIENT_ID = 'identity-service';
    process.env.KEYCLOAK_CLIENT_SECRET = 'test-secret';

    const account: UserAccount = {
      userId: 'seed-admin-sub',
      username: 'admin',
      firstName: 'Admin',
      lastName: 'User',
      enabled: true,
      emailVerified: false,
    };
    const stubIdentity: Partial<IdentityProviderPort> = {
      findByUsername: jest.fn(async () => null),
      create: jest.fn(async () => account),
      setTemporaryPassword: jest.fn(async () => undefined),
    };

    const {
      moduleClass,
      relayOutbox,
      restoreEnv: restoreSeedEnv,
    } = await createSeedAdminModule({ ignoreEnvFile: true });
    let app;
    let connection: DatabaseConnection | undefined;
    try {
      expect(relayOutbox).toBe(false);
      expect(process.env.SERVICE_NAME).toBe(DEFAULT_SEED_SERVICE_NAME);
      expect(process.env.RABBITMQ_URI).toBeUndefined();

      const moduleRef = await Test.createTestingModule({
        imports: [moduleClass],
      })
        .overrideProvider(IDENTITY_PROVIDER)
        .useValue(stubIdentity)
        .compile();

      app = moduleRef.createNestApplication();
      await app.init();

      connection = app.get(getDatabaseConnectionToken());
      expect(app.get(EventRegistry).source).toBe(DEFAULT_SEED_SERVICE_NAME);
      expect(await app.get(OutboxRelayService).processBatch()).toBe(0);

      const seeded = await app.get(AdminSeeder).seed({
        username: 'admin',
        email: 'admin@example.test',
        password: 'temp-password',
      });
      expect(seeded).toEqual({ userId: account.userId, created: true });

      const user = await connection
        .collection('users')
        .findOne({ keycloakUserId: account.userId });
      expect(user).toMatchObject({
        keycloakUserId: account.userId,
        username: 'admin',
        displayName: 'Admin User',
        profileVersion: 1,
      });

      const outboxRows = await connection
        .collection(OUTBOX_COLLECTION)
        .find({})
        .sort({ seq: 1 })
        .toArray();
      expect(outboxRows.map((row) => row.routingKey)).toEqual([
        'user.profile_updated',
        'user.created',
      ]);
      expect(outboxRows[0]).toMatchObject({
        source: DEFAULT_SEED_SERVICE_NAME,
        routingKey: 'user.profile_updated',
        status: 'pending',
        envelope: {
          source: DEFAULT_SEED_SERVICE_NAME,
          data: {
            userId: account.userId,
            username: 'admin',
            displayName: 'Admin User',
            profileVersion: 1,
          },
        },
      });
    } finally {
      try {
        if (connection) await connection.dropDatabase();
      } finally {
        try {
          if (app) await app.close();
        } finally {
          restoreSeedEnv();
        }
      }
    }
  });

  it('preserves RABBITMQ_URI when relayOutbox is explicitly enabled', async () => {
    delete process.env.SERVICE_NAME;
    process.env.RABBITMQ_URI = 'amqp://guest:guest@127.0.0.1:5672';

    const { relayOutbox, restoreEnv: restoreSeedEnv } =
      await createSeedAdminModule({ ignoreEnvFile: true, relayOutbox: true });
    try {
      expect(relayOutbox).toBe(true);
      expect(process.env.SERVICE_NAME).toBe(DEFAULT_SEED_SERVICE_NAME);
      expect(process.env.RABBITMQ_URI).toBe(
        'amqp://guest:guest@127.0.0.1:5672',
      );
    } finally {
      restoreSeedEnv();
    }
    expect(process.env.SERVICE_NAME).toBeUndefined();
    expect(process.env.RABBITMQ_URI).toBe('amqp://guest:guest@127.0.0.1:5672');
  });
});
