import type { ProfilePatch, User } from '../../domain/models/user';
import type { DirectoryUser } from '../../domain/models/user-account';

export type StoredUserNames = Pick<DirectoryUser, 'username' | 'displayName'>;

/** Shared persistence contract for command and query handlers. */
export interface UserRepositoryPort {
  recordPasswordReset(userId: string): Promise<void>;
  findByUserId(userId: string): Promise<User | null>;
  update(
    userId: string,
    patch: ProfilePatch,
    names: StoredUserNames,
  ): Promise<User>;
  /** Stores the profile of a new account and announces `user.created` once. */
  recordCreated(
    userId: string,
    enabled: boolean,
    names: StoredUserNames,
  ): Promise<void>;
  /**
   * Announces `user.status_changed` when the status differs from the stored
   * one; `wasEnabled` stands in for accounts with no stored status yet.
   */
  recordStatus(
    userId: string,
    enabled: boolean,
    wasEnabled: boolean,
    names: StoredUserNames,
  ): Promise<void>;
}
