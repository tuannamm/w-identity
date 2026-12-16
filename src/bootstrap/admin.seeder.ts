import { Inject, Injectable } from '@nestjs/common';
import type { IdentityProviderPort } from '../application/ports/identity-provider.port';
import type { UserRepositoryPort } from '../application/ports/user-repository.port';
import { IDENTITY_PROVIDER, USER_REPOSITORY } from './tokens';
import { toDirectoryUser } from '../domain/policies/directory.policy';

export interface AdminSeedConfig {
  username: string;
  email: string;
  /** Temporary: Keycloak forces a change at first login. Never logged. */
  password: string;
}
export type AdminSeedSettings =
  | { status: 'missing' }
  | { status: 'invalid'; problem: string }
  | { status: 'enabled'; config: AdminSeedConfig };

/** Reads SEED_ADMIN_USERNAME / _EMAIL / _PASSWORD for the seed-admin script. */
export function readAdminSeedSettings(
  read: (key: string) => string | undefined,
): AdminSeedSettings {
  const username = read('SEED_ADMIN_USERNAME')?.trim();
  if (!username) return { status: 'missing' };
  const email = read('SEED_ADMIN_EMAIL')?.trim();
  const password = read('SEED_ADMIN_PASSWORD');
  if (!email || !password)
    return {
      status: 'invalid',
      problem: 'SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are required',
    };
  if (username.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return { status: 'invalid', problem: 'Invalid username or email' };
  if (password.length < 3 || password.length > 128)
    return {
      status: 'invalid',
      problem: 'SEED_ADMIN_PASSWORD must be 3-128 characters',
    };
  return { status: 'enabled', config: { username, email, password } };
}

/**
 * Ensures the bootstrap admin account exists in Keycloak (`npm run seed:admin`).
 * Also ensures a local profile exists without replacing existing profile fields.
 * Idempotent. Roles live in w-authorization, whose
 * BOOTSTRAP_ADMIN_USER_ID must be set to the id this script prints.
 * - user missing in Keycloak → create it and set a temporary password;
 * - user exists → leave it (and its password) untouched.
 */
@Injectable()
export class AdminSeeder {
  constructor(
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProviderPort,
    @Inject(USER_REPOSITORY) private readonly profiles: UserRepositoryPort,
  ) {}

  async seed(
    config: AdminSeedConfig,
  ): Promise<{ userId: string; created: boolean }> {
    const existing = await this.identity.findByUsername(config.username);
    const account =
      existing ??
      (await this.identity.create({
        username: config.username,
        email: config.email,
      }));
    const { userId } = account;
    if (!existing) {
      try {
        await this.identity.setTemporaryPassword(userId, config.password);
      } catch {
        throw new Error(
          'Admin account was created but its initial password was not set; send a password reset email',
        );
      } finally {
        await this.profiles.recordCreated(
          userId,
          account.enabled,
          toDirectoryUser(account),
        );
      }
    } else
      await this.profiles.recordStatus(
        userId,
        account.enabled,
        account.enabled,
        toDirectoryUser(account),
      );
    return { userId, created: !existing };
  }
}
