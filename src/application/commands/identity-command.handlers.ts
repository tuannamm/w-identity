import type { UserAccount } from '../../domain/models/user-account';
import { ApplicationError } from '../errors/application-error';
import type { IdentityProviderPort } from '../ports/identity-provider.port';
import { AuthorizationPolicy } from '../security/authorization.policy';
import type { UserRepositoryPort } from '../ports/user-repository.port';
import { toDirectoryUser } from '../../domain/policies/directory.policy';
import {
  assertActiveAccount,
  validateProfilePatch,
} from '../../domain/policies/profile.policy';
import {
  CreateUserCommand,
  UpdateUserCommand,
  SetUserStatusCommand,
  ResetPasswordCommand,
  type ResetPasswordResult,
  UpdateMyProfileCommand,
} from './identity.commands';

export class CreateUserHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly auth: AuthorizationPolicy,
    /** Temporary: Keycloak forces the user to change it at first login. */
    private readonly generatePassword: () => string,
    private readonly profiles: UserRepositoryPort,
  ) {}
  async execute(request: CreateUserCommand) {
    const { input, actor } = request;
    this.auth.management(actor);
    const temporaryPassword = this.generatePassword();
    const account = await this.identity.create(input);
    try {
      await this.identity.setTemporaryPassword(
        account.userId,
        temporaryPassword,
      );
    } catch {
      // The account exists but cannot log in yet; tell the caller which one.
      throw new ApplicationError(
        'ACCOUNT_CREATED_PASSWORD_FAILED',
        'Account created; temporary password could not be set',
        { userId: account.userId },
      );
    } finally {
      // The account exists even if its temporary password could not be set.
      await this.profiles.recordCreated(
        account.userId,
        account.enabled,
        toDirectoryUser(account),
      );
    }
    return { ...account, temporaryPassword };
  }
}
export class UpdateUserHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly auth: AuthorizationPolicy,
    private readonly profiles: UserRepositoryPort,
  ) {}
  async execute(request: UpdateUserCommand) {
    const { input, actor } = request;
    this.auth.management(actor);
    await this.identity.update(input.userId, input.patch);
    const account = await this.identity.get(input.userId);
    await this.profiles.update(account.userId, {}, toDirectoryUser(account));
  }
}
export class SetUserStatusHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly auth: AuthorizationPolicy,
    private readonly profiles: UserRepositoryPort,
  ) {}
  async execute(request: SetUserStatusCommand) {
    const { input, actor } = request;
    this.auth.management(actor);
    await setUserStatus(
      this.identity,
      this.profiles,
      input.userId,
      input.enabled,
    );
  }
}
export async function setUserStatus(
  identity: IdentityProviderPort,
  profiles: UserRepositoryPort,
  userId: string,
  enabled: boolean,
  original?: UserAccount,
  wasEnabled?: boolean,
  beforeKeycloak?: () => Promise<void>,
) {
  if (!original) await beforeKeycloak?.();
  const account = original ?? (await identity.get(userId));
  if (account.enabled !== enabled) {
    await beforeKeycloak?.();
    // shortcut: leases assume Keycloak's 300 s default and must rise with it; pauses or later writes can outlive cancellation, upgrade to Keycloak-side fencing when strict ordering is required.
    await identity.setEnabled(userId, enabled);
  }
  // shortcut: Keycloak and this record are not one transaction; a failure or
  // race in between is healed by the countByStatus reconciliation.
  await profiles.recordStatus(
    userId,
    enabled,
    wasEnabled ?? account.enabled,
    toDirectoryUser(account),
  );
  if (!enabled) {
    await beforeKeycloak?.();
    try {
      await identity.logout(userId);
    } catch {
      throw new ApplicationError(
        'ACCOUNT_DISABLED_SESSION_FAILED',
        'Account disabled; session termination failed',
        { userId },
      );
    }
  }
  return account;
}
export class ResetPasswordHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly auth: AuthorizationPolicy,
    private readonly generatePassword: () => string,
    private readonly profiles: UserRepositoryPort,
  ) {}
  async execute(request: ResetPasswordCommand): Promise<ResetPasswordResult> {
    const { input, actor } = request;
    this.auth.management(actor);
    const { userId } = input;
    const temporaryPassword = this.generatePassword();
    await this.identity.setTemporaryPassword(userId, temporaryPassword);
    let sessionsRevoked = true;
    try {
      await this.identity.logout(userId);
    } catch {
      sessionsRevoked = false;
      console.error('PASSWORD_RESET_LOGOUT_FAILED', { userId });
    }
    await this.profiles.recordPasswordReset(userId);
    return { userId, temporaryPassword, sessionsRevoked };
  }
}
export class UpdateMyProfileHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly profiles: UserRepositoryPort,
    private readonly auth: AuthorizationPolicy,
  ) {}
  async execute(request: UpdateMyProfileCommand) {
    const { input, actor } = request;
    this.auth.authenticated(actor);
    const account = await this.identity.get(actor.userId);
    assertActiveAccount(account);
    const { firstName, lastName, ...patch } = validateProfilePatch(input);
    let named = account;
    if (firstName !== undefined || lastName !== undefined) {
      // Same order as UpdateUserHandler: Keycloak first, then copy what it
      // holds. A failed local write is returned to the caller, and repeating
      // the request converges both and emits user.profile_updated.
      await this.identity.update(actor.userId, { firstName, lastName });
      named = await this.identity.get(actor.userId);
    }
    return this.profiles.update(actor.userId, patch, toDirectoryUser(named));
  }
}
