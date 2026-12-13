/**
 * One-off script: ensures the admin account in Keycloak and its local MongoDB profile exist.
 *   npm run seed:admin   (reads SEED_ADMIN_USERNAME / _EMAIL / _PASSWORD from .env)
 * Idempotent. Loads only what it needs: no TCP server, discovery or health.
 * Defaults SERVICE_NAME to 'w-identity' and enqueues profile changes into the
 * shared transactional outbox without starting a broker relay unless
 * SEED_ADMIN_RELAY_OUTBOX=true is explicitly set.
 */
import {
  Module,
  type INestApplicationContext,
  type Type,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  KeycloakHttpClient,
  KeycloakModule,
} from '@lib-infrastructure/keycloak';
import { DatabaseModule } from '@lib-infrastructure/database';
import { CqrsModule } from '@nestjs/cqrs';
import {
  EventPublishModule,
  OutboxRelayService,
} from '@lib-infrastructure/events';
import { UserProfileUpdatedEvent } from './infrastructure/events/user-profile-updated.event';
import {
  UserCreatedEvent,
  UserPasswordResetEvent,
  UserStatusChangedEvent,
} from './infrastructure/events/user-status.events';
import { IDENTITY_PROVIDER, USER_REPOSITORY } from './bootstrap/tokens';
import { UserRepository } from './infrastructure/persistence/mongoose/user/user.repository';
import { AdminSeeder, readAdminSeedSettings } from './bootstrap/admin.seeder';
import { KeycloakIdentityAdapter } from './infrastructure/keycloak/keycloak-identity.adapter';

export const DEFAULT_SEED_SERVICE_NAME = 'w-identity';

export interface SeedAdminModuleOptions {
  ignoreEnvFile?: boolean;
  relayOutbox?: boolean;
}

export interface SeedAdminModuleContext {
  moduleClass: Type<unknown>;
  relayOutbox: boolean;
  restoreEnv: () => void;
}

function restoreEnvVar(key: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[key];
  else process.env[key] = previous;
}

export async function createSeedAdminModule(
  options: SeedAdminModuleOptions = {},
): Promise<SeedAdminModuleContext> {
  const previousServiceName = process.env.SERVICE_NAME;
  const previousRabbitMqUri = process.env.RABBITMQ_URI;
  const restoreEnv = () => {
    restoreEnvVar('SERVICE_NAME', previousServiceName);
    restoreEnvVar('RABBITMQ_URI', previousRabbitMqUri);
  };

  try {
    const configModule = await ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: options.ignoreEnvFile,
    });
    if (!process.env.SERVICE_NAME?.trim()) {
      process.env.SERVICE_NAME = DEFAULT_SEED_SERVICE_NAME;
    }
    const relayOutbox =
      options.relayOutbox ??
      process.env.SEED_ADMIN_RELAY_OUTBOX?.trim().toLowerCase() === 'true';
    if (!relayOutbox) {
      delete process.env.RABBITMQ_URI;
    }
    const exchange = process.env.RABBITMQ_EXCHANGE?.trim() || 'pm.events';

    @Module({
      imports: [
        configModule,
        CqrsModule.forRoot(),
        KeycloakModule,
        DatabaseModule,
        DatabaseModule.forFeature([UserRepository]),
        EventPublishModule.forRoot({ exchange }),
        EventPublishModule.forFeature([
          UserProfileUpdatedEvent,
          UserCreatedEvent,
          UserPasswordResetEvent,
          UserStatusChangedEvent,
        ]),
      ],
      providers: [
        {
          provide: IDENTITY_PROVIDER,
          inject: [KeycloakHttpClient],
          useFactory: (client: KeycloakHttpClient) =>
            new KeycloakIdentityAdapter(client),
        },
        { provide: USER_REPOSITORY, useExisting: UserRepository },
        AdminSeeder,
      ],
    })
    class SeedAdminModule {}

    return { moduleClass: SeedAdminModule, relayOutbox, restoreEnv };
  } catch (error) {
    restoreEnv();
    throw error;
  }
}

async function main(): Promise<void> {
  const { moduleClass, relayOutbox, restoreEnv } =
    await createSeedAdminModule();
  let app: INestApplicationContext | undefined;
  try {
    app = await NestFactory.createApplicationContext(moduleClass, {
      abortOnError: false,
      logger: ['error', 'warn'],
    });
    const config = app.get(ConfigService);
    const settings = readAdminSeedSettings((key) => config.get<string>(key));
    if (settings.status === 'missing')
      throw new Error('SEED_ADMIN_USERNAME is not set');
    if (settings.status === 'invalid') throw new Error(settings.problem);
    await app.init();
    const { userId, created } = await app
      .get(AdminSeeder)
      .seed(settings.config);
    if (relayOutbox && process.env.RABBITMQ_URI?.trim()) {
      await app.get(OutboxRelayService).processBatch();
    }
    console.log(
      created
        ? `Admin "${settings.config.username}" created (id ${userId}) with a temporary password; it must be changed at first login.`
        : `Admin "${settings.config.username}" already exists (id ${userId}); password left untouched.`,
    );
    console.log(`Local profile ensured in users (Keycloak id ${userId}).`);
    console.log(
      `Next: set BOOTSTRAP_ADMIN_USER_ID=${userId} in w-authorization so this user gets the admin role.`,
    );
  } finally {
    try {
      await app?.close();
    } finally {
      restoreEnv();
    }
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    // Only our own messages are printed: adapters already sanitize upstream errors.
    console.error(
      `seed:admin failed: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
    process.exitCode = 1;
  });
}
