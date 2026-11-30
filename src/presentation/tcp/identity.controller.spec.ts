import { Controller, Global, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ClientProxyFactory,
  MessagePattern,
  Transport,
  type ClientProxy,
} from '@nestjs/microservices';
import { IsString } from 'class-validator';
import { firstValueFrom } from 'rxjs';
import { DatabaseError } from '@lib-infrastructure/database';
import {
  GatewayInput,
  GatewayRpcModule,
} from '@lib-infrastructure/gateway-rpc/worker';
import * as Commands from '../../application/commands/identity.commands';
import { ApplicationError } from '../../application/errors/application-error';
import * as Queries from '../../application/queries/identity.queries';
import { DomainError } from '../../domain/errors/domain-error';
import { IdentityTcpModule } from './identity-tcp.module';

const auth = {
  user: { sub: 'admin-1', iss: 'https://idp.example/realms/pm' },
  requestId: 'req-1',
};

describe('IdentityController TCP contract', () => {
  let app: Awaited<ReturnType<typeof NestFactory.createMicroservice>>;
  let client: ClientProxy;
  let executeCommand: jest.Mock;
  let executeQuery: jest.Mock;

  beforeAll(async () => {
    executeCommand = jest.fn(async () => ({ ok: true }));
    executeQuery = jest.fn(async () => ({ ok: true }));

    @Global()
    @Module({
      providers: [
        { provide: CommandBus, useValue: { execute: executeCommand } },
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
    executeCommand.mockReset().mockResolvedValue({ ok: true });
    executeQuery.mockReset().mockResolvedValue({ ok: true });
  });

  const send = (pattern: string, data: Record<string, unknown>) =>
    firstValueFrom(client.send(pattern, data));

  it('dispatches all 9 identity MessagePattern handlers with flat inputs', async () => {
    await send('identity.users.create', {
      ...auth,
      username: 'alice',
      email: 'alice@example.test',
      firstName: 'Alice',
      idempotencyKey: 'idem-create',
    });
    const createCmd = executeCommand.mock.calls[0][0] as Commands.CreateUserCommand;
    expect(createCmd).toBeInstanceOf(Commands.CreateUserCommand);
    expect(createCmd.input).toEqual({
      username: 'alice',
      email: 'alice@example.test',
      firstName: 'Alice',
    });
    expect(createCmd.actor).toEqual({
      userId: 'admin-1',
      issuer: 'https://idp.example/realms/pm',
    });

    await send('identity.users.list', {
      ...auth,
      offset: '10',
      limit: '25',
      enabled: 'true',
      search: 'ali',
    });
    const listQuery = executeQuery.mock.calls[0][0] as Queries.ListUsersQuery;
    expect(listQuery).toBeInstanceOf(Queries.ListUsersQuery);
    expect(listQuery.input).toEqual({
      offset: 10,
      limit: 25,
      enabled: true,
      search: 'ali',
    });

    await send('identity.directory.list', {
      ...auth,
      ids: 'u-1',
    });
    const dirQuery = executeQuery.mock.calls[1][0] as Queries.ListDirectoryQuery;
    expect(dirQuery).toBeInstanceOf(Queries.ListDirectoryQuery);
    expect(dirQuery.input).toEqual({ page: 1, limit: 10, ids: ['u-1'] });

    await send('identity.users.get', { ...auth, id: 'u-1' });
    const getQuery = executeQuery.mock.calls[2][0] as Queries.GetUserQuery;
    expect(getQuery).toBeInstanceOf(Queries.GetUserQuery);
    expect(getQuery.input).toEqual({ userId: 'u-1' });

    await send('identity.users.update', {
      ...auth,
      id: 'u-1',
      email: 'new@example.test',
    });
    const updateCmd = executeCommand.mock.calls[1][0] as Commands.UpdateUserCommand;
    expect(updateCmd).toBeInstanceOf(Commands.UpdateUserCommand);
    expect(updateCmd.input).toEqual({
      userId: 'u-1',
      patch: { email: 'new@example.test' },
    });
    expect('firstName' in updateCmd.input.patch).toBe(false);

    await send('identity.users.setStatus', {
      ...auth,
      id: 'u-1',
      enabled: false,
    });
    const statusCmd = executeCommand.mock.calls[2][0] as Commands.SetUserStatusCommand;
    expect(statusCmd).toBeInstanceOf(Commands.SetUserStatusCommand);
    expect(statusCmd.input).toEqual({ userId: 'u-1', enabled: false });

    await send('identity.users.sendPasswordReset', { ...auth, id: 'u-1' });
    const resetCmd = executeCommand.mock.calls[3][0] as Commands.SendPasswordResetEmailCommand;
    expect(resetCmd).toBeInstanceOf(Commands.SendPasswordResetEmailCommand);
    expect(resetCmd.input).toEqual({ userId: 'u-1' });

    await send('identity.me.get', { ...auth, idempotencyKey: 'idem-me' });
    const meQuery = executeQuery.mock.calls[3][0] as Queries.GetMeQuery;
    expect(meQuery).toBeInstanceOf(Queries.GetMeQuery);
    expect(meQuery.actor).toEqual({
      userId: 'admin-1',
      issuer: 'https://idp.example/realms/pm',
    });

    await send('identity.me.updateProfile', {
      ...auth,
      locale: 'vi',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    const profileCmd = executeCommand.mock.calls[4][0] as Commands.UpdateMyProfileCommand;
    expect(profileCmd).toBeInstanceOf(Commands.UpdateMyProfileCommand);
    expect(profileCmd.input).toEqual({
      locale: 'vi',
      timezone: 'Asia/Ho_Chi_Minh',
    });
  });

  it('rejects extra fields on @NoInput identity.me.get', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      send('identity.me.get', { ...auth, extra: true }),
    ).rejects.toEqual({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid input fields',
      details: { fields: ['extra'] },
    });
    await expect(
      send('identity.me.get', { ...auth, params: {}, query: {}, meta: {} }),
    ).rejects.toEqual({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid input fields',
      details: { fields: ['meta', 'params', 'query'] },
    });
    expect(executeQuery).not.toHaveBeenCalled();
  });

  it('rejects missing or malformed user metadata with 401 UNAUTHENTICATED', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (const user of [
      undefined,
      null,
      { sub: 'alice' },
      { sub: '  ', iss: 'issuer' },
      { sub: 'alice', iss: '   ' },
      { sub: 'alice', iss: 'issuer', permissions: 'admin' },
    ]) {
      await expect(
        send('identity.me.get', {
          requestId: 'req-1',
          ...(user === undefined ? {} : { user }),
        }),
      ).rejects.toEqual({
        statusCode: 401,
        code: 'UNAUTHENTICATED',
        message: 'Unauthenticated',
      });
    }
    expect(executeQuery).not.toHaveBeenCalled();
  });

  it('maps domain, application, database and unexpected errors through IdentityErrorFilter', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    executeQuery.mockRejectedValueOnce(
      new DomainError('ACCOUNT_DISABLED', 'Account is disabled'),
    );
    await expect(send('identity.me.get', auth)).rejects.toEqual({
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Account is disabled',
    });

    executeCommand.mockRejectedValueOnce(
      new ApplicationError('ACCOUNT_CONFLICT', 'User already exists'),
    );
    await expect(
      send('identity.users.create', {
        ...auth,
        username: 'alice',
        email: 'alice@example.test',
      }),
    ).rejects.toEqual({
      statusCode: 409,
      code: 'ACCOUNT_CONFLICT',
      message: 'User already exists',
    });

    executeQuery.mockRejectedValueOnce(
      new DatabaseError('Profile storage unavailable'),
    );
    await expect(send('identity.me.get', auth)).rejects.toEqual({
      statusCode: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Profile storage unavailable',
    });

    executeQuery.mockRejectedValueOnce(new Error('mongodb://secret-password'));
    await expect(send('identity.me.get', auth)).rejects.toEqual({
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: 'Internal identity service error',
    });
  });
});

describe('GatewayRpcModule boot guard', () => {
  it('fails startup when a MessagePattern handler lacks GatewayInput or NoInput', async () => {
    @Controller()
    class MissingInputController {
      @MessagePattern('identity.missing.input')
      missing() {
        return 'bad';
      }
    }

    @Module({
      imports: [GatewayRpcModule.forRoot()],
      controllers: [MissingInputController],
    })
    class BadAppModule {}

    const badApp = await NestFactory.createMicroservice(BadAppModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
      logger: false,
      abortOnError: false,
    });
    try {
      await expect(badApp.init()).rejects.toThrow(/identity\.missing\.input/);
    } finally {
      await badApp.close();
    }
  });

  it('fails startup when a DTO declares a reserved gateway key', async () => {
    class ReservedKeyInput {
      @IsString()
      declare user: string;
    }

    @Controller()
    class ReservedDtoController {
      @MessagePattern('identity.reserved.dto')
      bad(@GatewayInput(ReservedKeyInput) input: ReservedKeyInput) {
        return input;
      }
    }

    @Module({
      imports: [GatewayRpcModule.forRoot()],
      controllers: [ReservedDtoController],
    })
    class BadDtoAppModule {}

    const badApp = await NestFactory.createMicroservice(BadDtoAppModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
      logger: false,
      abortOnError: false,
    });
    try {
      await expect(badApp.init()).rejects.toThrow(/reserved keys: user/);
    } finally {
      await badApp.close();
    }
  });
});
