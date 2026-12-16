import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import { IDENTITY_PROVIDER } from '../bootstrap/tokens';
import type { IdentityProviderPort } from '../application/ports/identity-provider.port';
import { ApplicationError } from '../application/errors/application-error';
import { statusOf } from '../domain/models/user-account';

@Injectable()
export class StatusBackfill implements OnModuleInit {
  constructor(
    @Inject(getDatabaseConnectionToken())
    private readonly db: DatabaseConnection,
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProviderPort,
  ) {}

  async onModuleInit(): Promise<void> {
    const users = this.db.collection('users');
    for await (const user of users.find({ status: { $exists: false } })) {
      try {
        const account = await this.identity.get(user.keycloakUserId);
        await users.updateOne(
          { _id: user._id, status: { $exists: false } },
          { $set: { status: statusOf(account.enabled) } },
        );
      } catch (error) {
        if (
          !(error instanceof ApplicationError) ||
          error.code !== 'USER_NOT_FOUND'
        )
          throw error;
      }
    }
  }
}
