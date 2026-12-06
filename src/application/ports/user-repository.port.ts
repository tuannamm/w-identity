import type { ProfilePatch, User } from '../../domain/models/user';
import type { DirectoryUser } from '../../domain/models/user-account';

export type StoredUserNames = Pick<DirectoryUser, 'username' | 'displayName'>;

/** Shared persistence contract for command and query handlers. */
export interface UserRepositoryPort {
  findByUserId(userId: string): Promise<User | null>;
  update(
    userId: string,
    patch: ProfilePatch,
    names: StoredUserNames,
  ): Promise<User>;
}
