import type {
  AccountPatch,
  CreateAccount,
  UserAccount,
  UserSearch,
} from '../../domain/models/user-account';
import type { IdentityProviderPort } from '../../application/ports/identity-provider.port';
import { ApplicationError } from '../../application/errors/application-error';
import { KeycloakHttpClient } from '@lib-infrastructure/keycloak';
import { mapKeycloakError } from './keycloak-error';
interface Representation {
  id: string;
  username: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  enabled: boolean;
  emailVerified?: boolean;
  serviceAccountClientId?: string;
}
function isHuman(user: Representation) {
  return (
    user.enabled &&
    user.serviceAccountClientId == null &&
    !user.username.toLowerCase().startsWith('service-account-')
  );
}

export class KeycloakIdentityAdapter implements IdentityProviderPort {
  constructor(private readonly http: KeycloakHttpClient) {}
  private async request(path: string, method = 'GET', body?: unknown) {
    try {
      return await this.http.request(path, method, body);
    } catch (error) {
      return mapKeycloakError(error);
    }
  }
  private async json<T>(path: string): Promise<T> {
    try {
      return await this.http.json<T>(path);
    } catch (error) {
      return mapKeycloakError(error);
    }
  }
  private async command(path: string, method: string, body?: unknown) {
    try {
      return await this.http.command(path, method, body);
    } catch (error) {
      return mapKeycloakError(error);
    }
  }
  private userPath(id: string) {
    return `/users/${encodeURIComponent(id)}`;
  }
  private map(user: Representation): UserAccount {
    return {
      userId: user.id,
      username: user.username,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      enabled: user.enabled,
      emailVerified: user.emailVerified ?? false,
    };
  }
  async create(input: CreateAccount) {
    const response = await this.request('/users', 'POST', {
      ...input,
      enabled: true,
      emailVerified: false,
      requiredActions: ['UPDATE_PASSWORD'],
    });
    const location = response.headers.get('location');
    await response.body?.cancel();
    const id = location?.split('/').pop();
    if (!id)
      throw new ApplicationError(
        'OPERATION_UNCERTAIN',
        'Account may have been created; missing identifier',
      );
    return this.map({ id: decodeURIComponent(id), ...input, enabled: true });
  }
  async get(id: string) {
    const user = await this.json<Representation>(this.userPath(id));
    return this.map(user);
  }
  async findByUsername(username: string) {
    const query = new URLSearchParams({
      username,
      exact: 'true',
      briefRepresentation: 'false',
    });
    const users = await this.json<Representation[]>(`/users?${query}`);
    const match = users.find(
      (user) => user.username.toLowerCase() === username.toLowerCase(),
    );
    return match ? this.map(match) : null;
  }
  async list(input: UserSearch) {
    const query = new URLSearchParams({
      first: String(input.offset),
      max: String(input.limit),
      briefRepresentation: 'false',
    });
    if (input.search !== undefined) query.set('search', input.search);
    if (input.enabled !== undefined)
      query.set('enabled', String(input.enabled));
    const users = await this.json<Representation[]>(`/users?${query}`);
    return users.map((user) => this.map(user));
  }
  async count(input: Pick<UserSearch, 'search' | 'enabled'>) {
    const query = new URLSearchParams();
    if (input.search !== undefined) query.set('search', input.search);
    if (input.enabled !== undefined)
      query.set('enabled', String(input.enabled));
    const total = await this.json<unknown>(`/users/count?${query}`);
    if (typeof total !== 'number' || !Number.isInteger(total) || total < 0)
      throw new ApplicationError(
        'DEPENDENCY_UNAVAILABLE',
        'Invalid identity provider response',
      );
    return total;
  }
  async getMany(ids: readonly string[]) {
    const found: (UserAccount | null)[] = [];
    // Keycloak has no "users by ids" endpoint: fetch one by one, a few at a time.
    for (let i = 0; i < ids.length; i += 10)
      found.push(
        ...(await Promise.all(
          ids.slice(i, i + 10).map(async (id) => {
            try {
              return await this.get(id);
            } catch (error) {
              // An unknown id is not an error for a lookup: it is just not returned.
              if (
                error instanceof ApplicationError &&
                error.code === 'USER_NOT_FOUND'
              )
                return null;
              throw error;
            }
          }),
        )),
      );
    return found.filter((user): user is UserAccount => user !== null);
  }
  async listDirectory(input: UserSearch) {
    // Keycloak has no server-side service-account filter, so scan all matching
    // users in batches of 100: O(N) per request, acceptable at the current scale.
    // For larger directories, consider caching or synchronizing a directory view.
    const batchSize = 100;
    const items: UserAccount[] = [];
    let total = 0;
    let offset = 0;
    for (;;) {
      const query = new URLSearchParams({
        first: String(offset),
        max: String(batchSize),
        briefRepresentation: 'false',
        enabled: 'true',
      });
      if (input.search !== undefined) query.set('search', input.search);
      const users = await this.json<Representation[]>(`/users?${query}`);
      for (const user of users) {
        if (!isHuman(user)) continue;
        if (total >= input.offset && total < input.offset + input.limit)
          items.push(this.map(user));
        total++;
      }
      offset += users.length;
      if (users.length < batchSize) break;
    }
    return { items, total };
  }
  async getManyDirectory(ids: readonly string[]) {
    const found: UserAccount[] = [];
    for (let i = 0; i < ids.length; i += 10) {
      const users = await Promise.all(
        ids.slice(i, i + 10).map(async (id) => {
          try {
            return await this.json<Representation>(this.userPath(id));
          } catch (error) {
            if (
              error instanceof ApplicationError &&
              error.code === 'USER_NOT_FOUND'
            )
              return null;
            throw error;
          }
        }),
      );
      found.push(
        ...users
          .filter(
            (user): user is Representation => user !== null && isHuman(user),
          )
          .map((user) => this.map(user)),
      );
    }
    return found;
  }
  async update(id: string, input: AccountPatch) {
    const current = await this.json<Representation>(this.userPath(id));
    await this.command(this.userPath(id), 'PUT', {
      ...input,
      ...(input.email !== undefined && input.email !== current.email
        ? { emailVerified: false }
        : {}),
    });
  }
  async setEnabled(id: string, enabled: boolean) {
    await this.command(this.userPath(id), 'PUT', { enabled });
  }
  async logout(id: string) {
    await this.command(`${this.userPath(id)}/logout`, 'POST');
  }
  async setTemporaryPassword(id: string, password: string) {
    await this.command(`${this.userPath(id)}/reset-password`, 'PUT', {
      type: 'password',
      value: password,
      temporary: true,
    });
  }
  async sendPasswordReset(id: string) {
    await this.command(`${this.userPath(id)}/execute-actions-email`, 'PUT', [
      'UPDATE_PASSWORD',
    ]);
  }
}
