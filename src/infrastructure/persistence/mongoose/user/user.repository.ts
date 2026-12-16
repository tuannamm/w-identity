import { Inject, Injectable } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import type { ClientSession } from 'mongoose';
import {
  DatabaseError,
  MongoDBRepository,
  UnitOfWork,
} from '@lib-infrastructure/database';
import { UserProfileUpdatedEvent } from '../../../events/user-profile-updated.event';
import type {
  StoredUserNames,
  UserRepositoryPort,
} from '../../../../application/ports/user-repository.port';
import type { ProfilePatch, User } from '../../../../domain/models/user';
import {
  statusOf,
  type UserStatus,
} from '../../../../domain/models/user-account';
import {
  UserCreatedEvent,
  UserPasswordResetEvent,
  UserStatusChangedEvent,
} from '../../../events/user-status.events';
import {
  UserPersistenceEntity,
  type ProfileRecord,
} from './user-persistence.entity';

const MAX_DUPLICATE_KEY_FALLBACKS = 5;

class KeycloakUserIdDuplicateRaceError extends Error {}

@Injectable()
export class UserRepository
  extends MongoDBRepository<ProfileRecord>
  implements UserRepositoryPort
{
  readonly entity = UserPersistenceEntity;
  @Inject(UnitOfWork)
  private readonly uow!: UnitOfWork;
  @Inject(EventBus)
  private readonly eventBus!: EventBus;

  private isKeycloakUserIdDuplicateKey(error: unknown): boolean {
    const mongo = error as {
      code?: number;
      keyPattern?: Record<string, unknown> | null;
      keyValue?: Record<string, unknown> | null;
      errmsg?: string;
      message?: string;
    } | null;
    if (mongo?.code !== 11000) return false;
    if (mongo.keyPattern && typeof mongo.keyPattern === 'object') {
      const keys = Object.keys(mongo.keyPattern);
      return keys.length === 1 && keys[0] === 'keycloakUserId';
    }
    if (mongo.keyValue && typeof mongo.keyValue === 'object') {
      const keys = Object.keys(mongo.keyValue);
      return keys.length === 1 && keys[0] === 'keycloakUserId';
    }
    return /\bindex:\s*keycloakUserId_1\b/.test(
      mongo.errmsg ?? mongo.message ?? '',
    );
  }
  private storageFailure(
    error: unknown,
    retryDuplicateKey = false,
  ): DatabaseError {
    const failure = new DatabaseError('Profile storage unavailable');
    const mongo = error as {
      hasErrorLabel?: (label: string) => boolean;
      errorLabels?: string[];
    } | null;
    if (
      (retryDuplicateKey && this.isKeycloakUserIdDuplicateKey(error)) ||
      mongo?.hasErrorLabel?.('TransientTransactionError') ||
      mongo?.errorLabels?.includes('TransientTransactionError')
    ) {
      Object.defineProperty(failure, 'errorLabels', {
        value: ['TransientTransactionError'],
      });
    }
    return failure;
  }
  private map(record: ProfileRecord): User {
    return {
      userId: record.keycloakUserId,
      avatarUrl: record.avatarUrl,
      phoneNumber: record.phoneNumber,
      timezone: record.timezone,
      locale: record.locale,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
  async findByUserId(userId: string): Promise<User | null> {
    try {
      const record = await this.model
        .findOne({ keycloakUserId: userId }, null, {
          session: this.currentSession(),
        })
        .lean()
        .exec();
      return record ? this.map(record) : null;
    } catch (error) {
      throw this.storageFailure(error);
    }
  }
  async update(
    userId: string,
    patch: ProfilePatch,
    names: StoredUserNames,
  ): Promise<User> {
    const fields = {
      ...patch,
      username: names.username,
      displayName: names.displayName,
    };
    try {
      if (this.uow.inTransaction()) {
        const unchanged = await this.updateUnchanged(
          userId,
          fields,
          this.uow.currentSession(),
        );
        if (unchanged) return unchanged;
        return await this.writeNameChangeOrCreate(userId, fields, true);
      }

      for (let attempt = 1; ; attempt++) {
        const unchanged = await this.updateUnchanged(userId, fields);
        if (unchanged) return unchanged;
        try {
          return await this.uow.run(() =>
            this.writeNameChangeOrCreate(userId, fields, false),
          );
        } catch (error) {
          if (
            error instanceof KeycloakUserIdDuplicateRaceError &&
            attempt < MAX_DUPLICATE_KEY_FALLBACKS
          ) {
            continue;
          }
          throw error;
        }
      }
    } catch (error) {
      throw this.storageFailure(error);
    }
  }
  async recordCreated(
    userId: string,
    enabled: boolean,
    names: StoredUserNames,
  ): Promise<void> {
    await this.uow.run(async () => {
      await this.update(userId, {}, names);
      const status = statusOf(enabled);
      if (
        await this.writeStatus(userId, { status: { $exists: false } }, status)
      )
        this.eventBus.publish(
          new UserCreatedEvent({ userId, status, entityVersion: 1 }),
        );
    });
  }
  async recordPasswordReset(userId: string): Promise<void> {
    await this.uow.run(async () => {
      this.eventBus.publish(new UserPasswordResetEvent({ userId }));
    });
  }
  async recordStatus(
    userId: string,
    enabled: boolean,
    wasEnabled: boolean,
    names: StoredUserNames,
  ): Promise<void> {
    await this.uow.run(async () => {
      await this.update(userId, {}, names);
      const stored = await this.model
        .findOne({ keycloakUserId: userId }, { status: 1 })
        .session(this.uow.currentSession() ?? null)
        .lean()
        .exec();
      const status = statusOf(enabled);
      const previousStatus = stored?.status ?? statusOf(wasEnabled);
      if (previousStatus === status) {
        if (stored?.status === undefined)
          await this.writeStatus(userId, { status: { $exists: false } }, status);
        return;
      }
      // Same snapshot as the read: a concurrent change aborts and retries.
      const entityVersion = await this.writeStatus(userId, {}, status);
      if (entityVersion)
        this.eventBus.publish(
          new UserStatusChangedEvent({
            userId,
            status,
            previousStatus,
            entityVersion,
          }),
        );
    });
  }
  /** Returns the new statusVersion, or undefined when `condition` fails. */
  private async writeStatus(
    userId: string,
    condition: Record<string, unknown>,
    status: UserStatus,
  ): Promise<number | undefined> {
    try {
      const record = await this.model
        .findOneAndUpdate(
          { keycloakUserId: userId, ...condition },
          { $set: { status }, $inc: { statusVersion: 1 } },
          { returnDocument: 'after', session: this.uow.currentSession() },
        )
        .lean()
        .exec();
      return record?.statusVersion;
    } catch (error) {
      throw this.storageFailure(error);
    }
  }
  private async updateUnchanged(
    userId: string,
    fields: ProfilePatch & StoredUserNames,
    session?: ClientSession,
  ): Promise<User | null> {
    const record = await this.model
      .findOneAndUpdate(
        {
          keycloakUserId: userId,
          username: fields.username,
          displayName: fields.displayName,
        },
        { $set: fields },
        {
          returnDocument: 'after',
          runValidators: true,
          ...(session ? { session } : {}),
        },
      )
      .lean()
      .exec();
    return record ? this.map(record) : null;
  }
  private async writeNameChangeOrCreate(
    userId: string,
    fields: ProfilePatch & StoredUserNames,
    retryDuplicateInTransaction: boolean,
  ): Promise<User> {
    const filter = {
      keycloakUserId: userId,
      $or: [
        { username: { $ne: fields.username } },
        { displayName: { $ne: fields.displayName } },
      ],
    };
    const update = {
      $set: fields,
      $inc: { profileVersion: 1 },
      $setOnInsert: { keycloakUserId: userId },
    };
    try {
      const record = await this.model
        .findOneAndUpdate(filter, update, {
          upsert: true,
          returnDocument: 'after',
          runValidators: true,
          setDefaultsOnInsert: true,
          session: this.uow.currentSession(),
        })
        .lean()
        .exec();
      if (
        !record ||
        typeof record.profileVersion !== 'number' ||
        !Number.isSafeInteger(record.profileVersion) ||
        record.profileVersion < 1
      ) {
        throw new Error('Missing profile');
      }
      this.eventBus.publish(
        new UserProfileUpdatedEvent({
          userId: record.keycloakUserId,
          displayName: record.displayName,
          username: record.username,
          profileVersion: record.profileVersion,
        }),
      );
      return this.map(record);
    } catch (error) {
      if (
        !retryDuplicateInTransaction &&
        this.isKeycloakUserIdDuplicateKey(error)
      ) {
        // Exit this transaction immediately so the caller can fall back to the
        // non-transactional unchanged-name path instead of burning tx retries.
        throw new KeycloakUserIdDuplicateRaceError();
      }
      // Inside an outer transaction, retry the whole unit of work on a
      // keycloakUserId duplicate-key race so name comparison uses a fresh snapshot.
      throw this.storageFailure(error, retryDuplicateInTransaction);
    }
  }
}
