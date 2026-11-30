import { ApplicationError } from '../errors/application-error';
import type { IdentityProviderPort } from '../ports/identity-provider.port';
import { AuthorizationPolicy } from '../security/authorization.policy';
import type { UserAccount } from '../../domain/models/user-account';
import { ListDirectoryHandler } from './identity-query.handlers';
import { ListDirectoryQuery } from './identity.queries';

const actor = { userId: 'alice', issuer: 'issuer' };
const acc = (id: string, enabled = true, extra: Partial<UserAccount> = {}) => ({
  userId: id,
  username: `user-${id}`,
  enabled,
  emailVerified: false,
  ...extra,
});

/** In-memory identity provider: only the directory-related methods are real. */
function fake(accounts: UserAccount[]) {
  const calls = {
    list: [] as unknown[],
    count: [] as unknown[],
    getMany: [] as unknown[],
  };
  const provider = {
    async list(input: { offset: number; limit: number; enabled?: boolean }) {
      calls.list.push(input);
      return accounts
        .filter(
          (a) => input.enabled === undefined || a.enabled === input.enabled,
        )
        .slice(input.offset, input.offset + input.limit);
    },
    async count(input: { enabled?: boolean }) {
      calls.count.push(input);
      return accounts.filter(
        (a) => input.enabled === undefined || a.enabled === input.enabled,
      ).length;
    },
    async getMany(ids: readonly string[]) {
      calls.getMany.push(ids);
      return ids
        .map((id) => accounts.find((a) => a.userId === id))
        .filter((a): a is UserAccount => !!a);
    },
  } as unknown as IdentityProviderPort;
  return { provider, calls };
}

const run = (
  provider: IdentityProviderPort,
  input: ConstructorParameters<typeof ListDirectoryQuery>[0],
  who = actor,
) =>
  new ListDirectoryHandler(provider, new AuthorizationPolicy('issuer')).execute(
    new ListDirectoryQuery(input, who),
  );

describe('ListDirectoryHandler', () => {
  it('pages enabled users only and maps to DirectoryUser', async () => {
    const { provider, calls } = fake([
      acc('1', true, { firstName: 'Ann', lastName: 'Lee', email: 'x@y.z' }),
      acc('2', false),
      acc('3'),
      acc('4'),
    ]);
    const result = await run(provider, { page: 2, limit: 1 });
    expect(calls.list).toEqual([
      { search: undefined, enabled: true, offset: 1, limit: 1 },
    ]);
    expect(result).toEqual({
      items: [{ userId: '3', username: 'user-3', displayName: 'user-3' }],
      total: 3,
      page: 2,
      limit: 1,
    });
  });

  it('passes a contains-search to the provider', async () => {
    const { provider, calls } = fake([acc('1')]);
    await run(provider, { search: 'ann', page: 1, limit: 10 });
    expect(calls.list[0]).toMatchObject({ search: '*ann*', enabled: true });
    expect(calls.count[0]).toEqual({ search: '*ann*', enabled: true });
  });

  it('by ids: returns exactly the enabled ones found, without paging', async () => {
    const { provider, calls } = fake([acc('1'), acc('2', false), acc('3')]);
    const result = await run(provider, {
      ids: ['3', 'missing', '2', '1'],
      page: 5,
      limit: 1,
    });
    expect(calls.list).toEqual([]);
    expect(result.items.map((u) => u.userId)).toEqual(['3', '1']);
    expect(result).toMatchObject({ total: 2, page: 1, limit: 4 });
  });

  it('requires an authenticated actor from the trusted issuer', async () => {
    const { provider } = fake([]);
    await expect(
      run(provider, { page: 1, limit: 10 }, { userId: 'x', issuer: 'evil' }),
    ).rejects.toBeInstanceOf(ApplicationError);
    await expect(
      run(provider, { page: 1, limit: 10 }, null as never),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
});
