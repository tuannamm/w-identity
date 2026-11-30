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
    async listDirectory(input: {
      offset: number;
      limit: number;
      enabled?: boolean;
      search?: string;
    }) {
      calls.list.push(input);
      const matching = accounts.filter(
        (a) =>
          a.enabled &&
          !a.username.startsWith('service-account-') &&
          (!input.search ||
            [a.username, a.firstName, a.lastName, a.email].some((v) =>
              v
                ?.toLowerCase()
                .includes(input.search!.replaceAll('*', '').toLowerCase()),
            )),
      );
      return {
        items: matching.slice(input.offset, input.offset + input.limit),
        total: matching.length,
      };
    },
    async getManyDirectory(ids: readonly string[]) {
      calls.getMany.push(ids);
      return ids
        .map((id) => accounts.find((a) => a.userId === id))
        .filter(
          (a): a is UserAccount =>
            !!a && a.enabled && !a.username.startsWith('service-account-'),
        );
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
  });

  it('by ids: returns exactly the enabled ones found, without paging', async () => {
    const { provider, calls } = fake([
      acc('1'),
      acc('2', false),
      acc('3'),
      acc('svc', true, { username: 'service-account-client' }),
    ]);
    const result = await run(provider, {
      ids: ['3', 'missing', '2', '1', 'svc'],
      page: 5,
      limit: 1,
    });
    expect(calls.list).toEqual([]);
    expect(result.items.map((u) => u.userId)).toEqual(['3', '1']);
    expect(result).toMatchObject({ total: 2, page: 1, limit: 5 });
  });

  it('fills first, middle and last pages around service accounts and counts only humans', async () => {
    const { provider } = fake([
      acc('s1', true, { username: 'service-account-one' }),
      acc('1'),
      acc('2'),
      acc('s2', true, { username: 'service-account-two' }),
      acc('3'),
      acc('4'),
      acc('5'),
    ]);
    for (const [page, ids] of [
      [1, ['1', '2']],
      [2, ['3', '4']],
      [3, ['5']],
    ] as const) {
      const result = await run(provider, { page, limit: 2 });
      expect(result.items.map((u) => u.userId)).toEqual(ids);
      expect(result.total).toBe(5);
    }
    const onlyService = await run(provider, {
      search: 'service-account',
      page: 1,
      limit: 2,
    });
    expect(onlyService).toMatchObject({ items: [], total: 0 });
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
