import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ListDirectoryQuery } from '../../application/queries/identity.queries';
import { IdentityController } from './identity.controller';
import type { GatewayRequest } from './contracts/gateway.contracts';

const request = (
  query: Record<string, string | string[]>,
  user: GatewayRequest['user'] | null = { sub: 'alice', iss: 'issuer' },
): GatewayRequest => ({
  params: {},
  query,
  user: user ?? undefined,
  meta: {
    requestId: 'r1',
    operationId: 'identity.directory.list',
    project: 'p',
  },
});

function controller() {
  const execute = jest.fn(async () => ({
    items: [],
    total: 0,
    page: 1,
    limit: 10,
  }));
  const instance = new IdentityController(
    { execute: jest.fn() } as unknown as CommandBus,
    { execute } as unknown as QueryBus,
  );
  return { instance, execute };
}

describe('IdentityController identity.directory.list', () => {
  it('maps the gateway query to a ListDirectoryQuery with the actor', async () => {
    const { instance, execute } = controller();
    await instance.directory(
      request({ search: 'ann', ids: ['a', 'b'], page: '2', limit: '5' }),
    );
    const query = (execute.mock.calls[0] as unknown[])[0] as ListDirectoryQuery;
    expect(query).toBeInstanceOf(ListDirectoryQuery);
    expect(query.input).toEqual({
      search: 'ann',
      ids: ['a', 'b'],
      page: 2,
      limit: 5,
    });
    expect(query.actor).toEqual({ userId: 'alice', issuer: 'issuer' });
  });

  it('applies defaults', async () => {
    const { instance, execute } = controller();
    await instance.directory(request({}));
    const query = (execute.mock.calls[0] as unknown[])[0] as ListDirectoryQuery;
    expect(query.input).toEqual({ page: 1, limit: 10 });
  });

  it('rejects invalid query and unauthenticated callers before the bus', async () => {
    const { instance, execute } = controller();
    await expect(
      instance.directory(request({ limit: '500' })),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(instance.directory(request({}, null))).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
