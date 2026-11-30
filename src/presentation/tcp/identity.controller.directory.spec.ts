import { Global, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ClientProxyFactory,
  Transport,
  type ClientProxy,
} from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import { ListDirectoryQuery } from '../../application/queries/identity.queries';
import { IdentityTcpModule } from './identity-tcp.module';

describe('IdentityController identity.directory.list', () => {
  let app: Awaited<ReturnType<typeof NestFactory.createMicroservice>>;
  let client: ClientProxy;
  let executeQuery: jest.Mock;

  beforeAll(async () => {
    executeQuery = jest.fn(async () => ({
      items: [],
      total: 0,
      page: 1,
      limit: 10,
    }));

    @Global()
    @Module({
      providers: [
        { provide: CommandBus, useValue: { execute: jest.fn() } },
        { provide: QueryBus, useValue: { execute: executeQuery } },
      ],
      exports: [CommandBus, QueryBus],
    })
    class MockCqrsModule {}

    @Module({
      imports: [MockCqrsModule, IdentityTcpModule],
    })
    class TestModule {}

    app = await NestFactory.createMicroservice(TestModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
      logger: false,
    });
    await app.listen();
    const { port } = (
      app.unwrap() as { address: () => { port: number } }
    ).address();
    client = ClientProxyFactory.create({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port },
    });
  });

  afterAll(async () => {
    client.close();
    await app.close();
  });

  beforeEach(() => {
    executeQuery.mockClear();
  });

  const send = (data: Record<string, unknown>) =>
    firstValueFrom(client.send('identity.directory.list', data));

  it('maps the flat gateway query to a ListDirectoryQuery with the actor', async () => {
    await send({
      search: 'ann',
      ids: ['a', 'b'],
      page: '2',
      limit: '5',
      user: { sub: 'alice', iss: 'issuer' },
      requestId: 'r1',
    });
    const query = (
      executeQuery.mock.calls[0] as unknown[]
    )[0] as ListDirectoryQuery;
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
    await send({
      user: { sub: 'alice', iss: 'issuer' },
      requestId: 'r1',
    });
    const query = (
      executeQuery.mock.calls[0] as unknown[]
    )[0] as ListDirectoryQuery;
    expect(query.input).toEqual({ page: 1, limit: 10 });
  });

  it('rejects invalid query and unauthenticated callers before the bus', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      send({
        limit: '500',
        user: { sub: 'alice', iss: 'issuer' },
        requestId: 'r1',
      }),
    ).rejects.toEqual({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid input fields',
      details: { fields: ['limit'] },
    });
    await expect(send({ requestId: 'r1' })).rejects.toEqual({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
      message: 'Unauthenticated',
    });
    expect(executeQuery).not.toHaveBeenCalled();
  });
});
