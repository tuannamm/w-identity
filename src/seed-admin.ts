/**
 * One-off script: ensures the admin account in Keycloak and its local MongoDB profile exist.
 *   npm run seed:admin   (reads SEED_ADMIN_USERNAME / _EMAIL / _PASSWORD from .env)
 * Idempotent. Loads only what it needs: no TCP server, RabbitMQ, discovery or health.
 */
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  KeycloakHttpClient,
  KeycloakModule,
} from '@lib-infrastructure/keycloak';
import { DatabaseModule } from '@lib-infrastructure/database';
import { IDENTITY_PROVIDER, USER_REPOSITORY } from './bootstrap/tokens';
import { UserRepository } from './infrastructure/persistence/mongoose/user/user.repository';
import { AdminSeeder, readAdminSeedSettings } from './bootstrap/admin.seeder';
import { KeycloakIdentityAdapter } from './infrastructure/keycloak/keycloak-identity.adapter';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    KeycloakModule,
    DatabaseModule,
    DatabaseModule.forFeature([UserRepository]),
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

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(SeedAdminModule, {
    abortOnError: false,
    logger: ['error', 'warn'],
  });
  try {
    const config = app.get(ConfigService);
    const settings = readAdminSeedSettings((key) => config.get<string>(key));
    if (settings.status === 'missing')
      throw new Error('SEED_ADMIN_USERNAME is not set');
    if (settings.status === 'invalid') throw new Error(settings.problem);
    await app.init();
    const { userId, created } = await app
      .get(AdminSeeder)
      .seed(settings.config);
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
    await app.close();
  }
}

main().catch((error: unknown) => {
  // Only our own messages are printed: adapters already sanitize upstream errors.
  console.error(
    `seed:admin failed: ${error instanceof Error ? error.message : 'unknown error'}`,
  );
  process.exitCode = 1;
});
