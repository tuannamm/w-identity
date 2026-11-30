import type { ArgumentsHost } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import { DatabaseError } from '@lib-infrastructure/database';
import { GatewayInputError } from '@lib-infrastructure/gateway-rpc';
import {
  ApplicationError,
  type ErrorCode,
} from '../../../application/errors/application-error';
import { DomainError } from '../../../domain/errors/domain-error';
import { IdentityErrorFilter, mapIdentityError } from './identity-error.filter';

function createHost(
  data: Record<string, unknown> = {},
  pattern = 'identity.me.get',
): ArgumentsHost {
  return {
    switchToRpc: () => ({
      getData: () => data,
      getContext: () => ({ getPattern: () => pattern }),
    }),
  } as unknown as ArgumentsHost;
}

describe('identity RPC errors', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each<[ErrorCode, number]>([
    ['UNAUTHENTICATED', 401],
    ['FORBIDDEN', 403],
    ['VALIDATION_ERROR', 400],
    ['USER_NOT_FOUND', 404],
    ['ACCOUNT_CONFLICT', 409],
    ['DEPENDENCY_UNAVAILABLE', 503],
    ['DEPENDENCY_FORBIDDEN', 503],
    ['OPERATION_UNCERTAIN', 502],
    ['ACCOUNT_DISABLED_SESSION_FAILED', 502],
    ['ACCOUNT_CREATED_PASSWORD_FAILED', 502],
  ])('maps %s to HTTP %s', (code, statusCode) => {
    expect(
      mapIdentityError(
        new ApplicationError(code, 'Safe message', { field: 'email' }),
      ),
    ).toEqual({
      statusCode,
      code,
      message: 'Safe message',
      details: { field: 'email' },
    });
  });

  it.each([
    ['ACCOUNT_DISABLED', 403, 'FORBIDDEN'],
    ['INVALID_PROFILE', 400, 'VALIDATION_ERROR'],
  ] as const)('maps domain error %s', (domainCode, statusCode, code) => {
    expect(mapIdentityError(new DomainError(domainCode, 'Safe message'))).toEqual(
      {
        statusCode,
        code,
        message: 'Safe message',
      },
    );
  });

  it('maps DatabaseError to 503', () => {
    expect(
      mapIdentityError(new DatabaseError('Profile storage unavailable')),
    ).toEqual({
      statusCode: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Profile storage unavailable',
    });
  });

  it.each([new Error('password=secret'), 'secret', undefined, null])(
    'sanitizes unexpected errors: %p',
    async (error) => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      expect(mapIdentityError(error)).toBeUndefined();
      await expect(
        firstValueFrom(new IdentityErrorFilter().catch(error, createHost())),
      ).rejects.toEqual({
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Internal identity service error',
      });
    },
  );

  it('preserves GatewayInputError and strips extras from RpcException', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const filter = new IdentityErrorFilter();

    await expect(
      firstValueFrom(
        filter.catch(
          new GatewayInputError(400, 'VALIDATION_ERROR', 'Invalid input fields', {
            fields: ['email'],
          }),
          createHost(),
        ),
      ),
    ).rejects.toEqual({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid input fields',
      details: { fields: ['email'] },
    });

    await expect(
      firstValueFrom(
        filter.catch(
          new RpcException({
            statusCode: 409,
            code: 'ACCOUNT_CONFLICT',
            message: 'Already exists',
            stack: 'secret-stack',
          }),
          createHost(),
        ),
      ),
    ).rejects.toEqual({
      statusCode: 409,
      code: 'ACCOUNT_CONFLICT',
      message: 'Already exists',
    });
  });

  it('emits the RPC error and logs only flat request context', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const data = {
      requestId: 'req-1',
      user: { sub: 'alice', iss: 'issuer', token: 'secret' },
    };
    await expect(
      firstValueFrom(
        new IdentityErrorFilter().catch(
          new Error('password=secret'),
          createHost(data, 'identity.me.get'),
        ),
      ),
    ).rejects.toEqual({
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: 'Internal identity service error',
    });
    expect(JSON.parse(warn.mock.calls[0][0] as string)).toEqual({
      requestId: 'req-1',
      actor: 'alice',
      operation: 'identity.me.get',
      status: 500,
      code: 'INTERNAL_ERROR',
    });
  });
});
