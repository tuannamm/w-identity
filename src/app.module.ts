import { StatusBackfill } from './infrastructure/status-backfill';
import { OperationReceiptsModule } from './infrastructure/operation-receipts';
import { CqrsModule } from '@nestjs/cqrs';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  DatabaseModule,
  createDatabaseIndicator,
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import { HealthModule, ServiceDiscoveryModule } from '@lib-infrastructure/core';
import { RabbitMQModule, RabbitMQService } from '@lib-infrastructure/rabbitmq';
import {
  EventConsumeModule,
  EventPublishModule,
} from '@lib-infrastructure/events';
import { UserStatusCommandsController } from './presentation/commands/user-status.controller';
import {
  DisableUserResultEvent,
  EnableUserResultEvent,
} from './infrastructure/events/user-status-result.events';
import { UserProfileUpdatedEvent } from './infrastructure/events/user-profile-updated.event';
import {
  UserCreatedEvent,
  UserPasswordResetEvent,
  UserStatusChangedEvent,
} from './infrastructure/events/user-status.events';
import {
  KeycloakModule,
  KeycloakHttpClient,
} from '@lib-infrastructure/keycloak';
import { IDENTITY_PROVIDER, USER_REPOSITORY } from './bootstrap/tokens';
import { UserRepository } from './infrastructure/persistence/mongoose/user/user.repository';
import { KeycloakIdentityAdapter } from './infrastructure/keycloak/keycloak-identity.adapter';
import { AuthorizationPolicy } from './application/security/authorization.policy';
import { IdentityCqrsHandlers } from './presentation/cqrs/identity.handlers';
import { IdentityTcpModule } from './presentation/tcp/identity-tcp.module';
const rabbitMQ = RabbitMQModule.forRootAsync({
  imports: [ConfigModule],
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    exchange: config.get<string>('RABBITMQ_EXCHANGE', 'pm.events'),
    // URI, queue, DLX/DLQ and retry are validated by the shared module after .env loads.
  }),
});
@Module({
  imports: [
    OperationReceiptsModule,
    CqrsModule.forRoot(),
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
    }),
    DatabaseModule,
    DatabaseModule.forFeature([UserRepository]),
    KeycloakModule,
    rabbitMQ,
    EventPublishModule.forRoot({
      exchange: process.env.RABBITMQ_EXCHANGE?.trim() || 'pm.events',
    }),
    EventPublishModule.forFeature([
      UserProfileUpdatedEvent,
      UserCreatedEvent,
      UserPasswordResetEvent,
      UserStatusChangedEvent,
      DisableUserResultEvent,
      EnableUserResultEvent,
    ]),
    EventConsumeModule.forRoot(),
    ServiceDiscoveryModule.forRoot(),
    IdentityTcpModule,
    HealthModule.forRootAsync({
      imports: [DatabaseModule, rabbitMQ],
      inject: [getDatabaseConnectionToken(), RabbitMQService],
      useFactory: (
        connection: DatabaseConnection,
        rabbit: RabbitMQService,
      ) => ({
        indicators: [
          createDatabaseIndicator(connection),
          {
            name: 'rabbitmq',
            probes: ['ready'],
            check: async () => ({ status: rabbit.isReady ? 'up' : 'down' }),
          },
        ],
      }),
    }),
  ],
  controllers: [UserStatusCommandsController],
  providers: [
    StatusBackfill,
    {
      provide: USER_REPOSITORY,
      useExisting: UserRepository,
    },
    {
      provide: IDENTITY_PROVIDER,
      inject: [KeycloakHttpClient],
      useFactory: (client: KeycloakHttpClient) =>
        new KeycloakIdentityAdapter(client),
    },
    {
      provide: AuthorizationPolicy,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new AuthorizationPolicy(config.get<string>('KEYCLOAK_ISSUER', '')),
    },
    ...IdentityCqrsHandlers,
  ],
})
export class AppModule {}
