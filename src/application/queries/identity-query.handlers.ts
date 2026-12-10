import { ApplicationError } from '../errors/application-error';
import type { IdentityProviderPort } from '../ports/identity-provider.port';
import { AuthorizationPolicy } from '../security/authorization.policy';
import type { UserRepositoryPort } from '../ports/user-repository.port';
import { assertActiveAccount } from '../../domain/policies/profile.policy';
import {
  toContainsSearch,
  toDirectoryUser,
} from '../../domain/policies/directory.policy';
import {
  ListUsersQuery,
  ListDirectoryQuery,
  GetUserQuery,
  GetMeQuery,
  CountUsersByStatusQuery,
} from './identity.queries';

export class ListUsersHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly auth: AuthorizationPolicy,
  ) {}
  async execute(request: ListUsersQuery) {
    const { input, actor } = request;
    this.auth.management(actor);
    if (
      !Number.isInteger(input.offset) ||
      input.offset < 0 ||
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 100
    )
      throw new ApplicationError('VALIDATION_ERROR', 'Invalid pagination');
    return {
      items: await this.identity.list(input),
      offset: input.offset,
      limit: input.limit,
    };
  }
}
/** Any authenticated user may look people up (e.g. to pick a project member); enabled accounts only. */
export class ListDirectoryHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly auth: AuthorizationPolicy,
  ) {}
  async execute(request: ListDirectoryQuery) {
    const { input, actor } = request;
    this.auth.authenticated(actor);
    if (input.ids?.length) {
      const accounts = await this.identity.getManyDirectory(input.ids);
      const items = accounts
        .filter((account) => account.enabled)
        .map(toDirectoryUser);
      return {
        items,
        total: items.length,
        page: 1,
        limit: input.ids.length,
      };
    }
    const filter = {
      search: toContainsSearch(input.search),
      enabled: true,
    };
    const { items: accounts, total } = await this.identity.listDirectory({
      ...filter,
      offset: (input.page - 1) * input.limit,
      limit: input.limit,
    });
    return {
      // Keycloak already filtered on enabled; the second filter is a cheap guard.
      items: accounts.filter((account) => account.enabled).map(toDirectoryUser),
      total,
      page: input.page,
      limit: input.limit,
    };
  }
}
export class GetUserHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly profiles: UserRepositoryPort,
    private readonly auth: AuthorizationPolicy,
  ) {}
  async execute(request: GetUserQuery) {
    const { input, actor } = request;
    this.auth.management(actor);
    const account = await this.identity.get(input.userId);
    return {
      ...account,
      profile: await this.profiles.findByUserId(account.userId),
    };
  }
}
export class GetMeHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly profiles: UserRepositoryPort,
    private readonly auth: AuthorizationPolicy,
  ) {}
  async execute(request: GetMeQuery) {
    const { actor } = request;
    this.auth.authenticated(actor);
    const account = await this.identity.get(actor.userId);
    assertActiveAccount(account);
    return {
      ...account,
      profile: await this.profiles.findByUserId(actor.userId),
    };
  }
}

/** Reconciliation read for system callers only; Keycloak owns the status. */
export class CountUsersByStatusHandler {
  constructor(
    private readonly identity: IdentityProviderPort,
    private readonly callers: ReadonlySet<string>,
  ) {}
  async execute({ callerId }: CountUsersByStatusQuery) {
    if (!this.callers.has(callerId))
      throw new ApplicationError('FORBIDDEN', 'Caller is not allowed');
    const asOf = new Date().toISOString();
    // Keycloak's enabled count includes service accounts; the directory does
    // not. It scans every account, which is fine for a periodic reconciliation.
    const [{ total: active }, disabled] = await Promise.all([
      this.identity.listDirectory({ offset: 0, limit: 0 }),
      this.identity.count({ enabled: false }),
    ]);
    return { active, disabled, asOf };
  }
}
