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
  SendPasswordResetEmailCommand,
  UpdateMyProfileCommand,
} from './identity.commands';

export class CreateUserHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly auth: AuthorizationPolicy,
    /** Temporary: Keycloak forces the user to change it at first login. */
    private readonly defaultPassword: string,
    private readonly profiles: UserRepositoryPort,
  ) {}
  async execute(request: CreateUserCommand) {
    const { input, actor } = request;
    this.auth.management(actor);
    const account = await this.identity.create(input);
    try {
      await this.identity.setTemporaryPassword(
        account.userId,
        this.defaultPassword,
      );
    } catch {
      // The account exists but cannot log in yet; tell the caller which one.
      throw new ApplicationError(
        'ACCOUNT_CREATED_PASSWORD_FAILED',
        'Account created; default password could not be set',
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
    return account;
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
    const account = await this.identity.get(input.userId);
    await this.identity.setEnabled(input.userId, input.enabled);
    // shortcut: Keycloak and this record are not one transaction; a failure or
    // race in between is healed by the countByStatus reconciliation.
    await this.profiles.recordStatus(
      input.userId,
      input.enabled,
      account.enabled,
      toDirectoryUser(account),
    );
    if (!input.enabled) {
      try {
        await this.identity.logout(input.userId);
      } catch {
        throw new ApplicationError(
          'ACCOUNT_DISABLED_SESSION_FAILED',
          'Account disabled; session termination failed',
          { userId: input.userId },
        );
      }
    }
  }
}
export class SendPasswordResetEmailHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly auth: AuthorizationPolicy,
  ) {}
  async execute(request: SendPasswordResetEmailCommand) {
    const { input, actor } = request;
    this.auth.management(actor);
    await this.identity.sendPasswordReset(input.userId);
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
