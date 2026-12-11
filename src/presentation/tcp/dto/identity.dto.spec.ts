import { IsString } from 'class-validator';
import { GatewayInputError } from '@lib-infrastructure/gateway-rpc';
import { parseGatewayInput } from '@lib-infrastructure/gateway-rpc/worker';
import { CreateUserInput } from './create-user.input';
import { GetUserInput } from './get-user.input';
import { ListDirectoryInput } from './list-directory.input';
import { ListUsersInput } from './list-users.input';
import { SendPasswordResetInput } from './send-password-reset.input';
import { SetUserStatusInput } from './set-user-status.input';
import { UpdateMyProfileInput } from './update-my-profile.input';
import { UpdateUserInput } from './update-user.input';

describe('TCP flat input DTO validation', () => {
  it('accepts every DTO, normalizes query inputs, and preserves valid strings', () => {
    expect({
      ...parseGatewayInput(UpdateMyProfileInput, {
        locale: 'vi',
        timezone: 'Asia/Ho_Chi_Minh',
        avatarUrl: 'https://example.com/a',
        phoneNumber: ' x ',
      }),
    }).toEqual({
      locale: 'vi',
      timezone: 'Asia/Ho_Chi_Minh',
      avatarUrl: 'https://example.com/a',
      phoneNumber: ' x ',
    });
    expect({
      ...parseGatewayInput(CreateUserInput, {
        username: ' x ',
        email: 'a@b.c',
      }),
    }).toEqual({ username: ' x ', email: 'a@b.c' });
    expect({
      ...parseGatewayInput(UpdateUserInput, { id: 'u1', firstName: 'A' }),
    }).toEqual({ id: 'u1', firstName: 'A' });
    expect({
      ...parseGatewayInput(SetUserStatusInput, { id: 'u1', enabled: false }),
    }).toEqual({ id: 'u1', enabled: false });
    expect({
      ...parseGatewayInput(GetUserInput, { id: 'abc' }),
    }).toEqual({ id: 'abc' });
    expect({
      ...parseGatewayInput(SendPasswordResetInput, { id: 'abc' }),
    }).toEqual({ id: 'abc' });
    expect({
      ...parseGatewayInput(ListUsersInput, {}),
    }).toEqual({ offset: 0, limit: 20 });
    expect({
      ...parseGatewayInput(ListUsersInput, {
        offset: '2',
        limit: '100',
        enabled: 'false',
        search: 'a',
      }),
    }).toEqual({ offset: 2, limit: 100, enabled: false, search: 'a' });
    expect({
      ...parseGatewayInput(ListUsersInput, {
        offset: 5,
        limit: 50,
        enabled: true,
      }),
    }).toEqual({ offset: 5, limit: 50, enabled: true });
    expect({
      ...parseGatewayInput(ListDirectoryInput, {
        page: '2',
        limit: '25',
        ids: 'u1',
      }),
    }).toEqual({ page: 2, limit: 25, ids: ['u1'] });
  });

  it('strips reserved gateway keys without leaking them onto DTO instances', () => {
    const parsed = parseGatewayInput(CreateUserInput, {
      username: 'alice',
      email: 'alice@example.test',
      user: { sub: 'admin', iss: 'issuer' },
      requestId: 'req-1',
      idempotencyKey: 'idem-1',
    });
    expect({ ...parsed }).toEqual({
      username: 'alice',
      email: 'alice@example.test',
    });
    expect('user' in parsed).toBe(false);
    expect('requestId' in parsed).toBe(false);
    expect('idempotencyKey' in parsed).toBe(false);
  });

  it('treats undefined optional fields as absent so PATCH never erases fields', () => {
    const updatedUser = parseGatewayInput(UpdateUserInput, {
      id: 'u1',
      email: 'a@b.c',
      firstName: undefined,
      lastName: undefined,
    });
    expect({ ...updatedUser }).toEqual({ id: 'u1', email: 'a@b.c' });
    expect('firstName' in updatedUser).toBe(false);
    expect('lastName' in updatedUser).toBe(false);

    const updatedProfile = parseGatewayInput(UpdateMyProfileInput, {
      locale: 'vi',
      avatarUrl: undefined,
      phoneNumber: undefined,
      timezone: undefined,
    });
    expect({ ...updatedProfile }).toEqual({ locale: 'vi' });
    expect('phoneNumber' in updatedProfile).toBe(false);

    const listUsers = parseGatewayInput(ListUsersInput, {
      offset: undefined,
      limit: undefined,
      search: undefined,
      enabled: undefined,
    });
    expect({ ...listUsers }).toEqual({ offset: 0, limit: 20 });
    expect('search' in listUsers).toBe(false);
    expect('enabled' in listUsers).toBe(false);
  });

  it('rejects RequireAtLeastOne DTOs when optional fields are missing or all undefined', () => {
    for (const payload of [
      { id: 'u1' },
      { id: 'u1', email: undefined, firstName: undefined, lastName: undefined },
    ]) {
      try {
        parseGatewayInput(UpdateUserInput, payload);
        throw new Error('Expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(GatewayInputError);
        expect((error as GatewayInputError).toPayload()).toEqual({
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'At least one field is required',
          details: { fields: ['email', 'firstName', 'lastName'] },
        });
      }
    }

    for (const payload of [{}, { locale: undefined, timezone: undefined }]) {
      try {
        parseGatewayInput(UpdateMyProfileInput, payload);
        throw new Error('Expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(GatewayInputError);
        expect((error as GatewayInputError).toPayload()).toEqual({
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'At least one field is required',
          details: {
            fields: [
              'avatarUrl',
              'firstName',
              'lastName',
              'locale',
              'phoneNumber',
              'timezone',
            ],
          },
        });
      }
    }
  });

  it('rejects null on optional and required fields with exact sorted fields', () => {
    const nullCases: [new () => object, Record<string, unknown>, string[]][] = [
      [CreateUserInput, { username: 'a', email: 'a@b.c', firstName: null }, ['firstName']],
      [CreateUserInput, { username: 'a', email: 'a@b.c', lastName: null }, ['lastName']],
      [UpdateUserInput, { id: 'u1', firstName: null }, ['firstName']],
      [UpdateUserInput, { id: 'u1', email: null, lastName: null }, ['email', 'lastName']],
      [UpdateMyProfileInput, { locale: null }, ['locale']],
      [UpdateMyProfileInput, { avatarUrl: null, timezone: null }, ['avatarUrl', 'timezone']],
      [ListUsersInput, { offset: null }, ['offset']],
      [ListUsersInput, { limit: null }, ['limit']],
      [ListUsersInput, { search: null }, ['search']],
      [ListUsersInput, { enabled: null }, ['enabled']],
    ];
    for (const [dto, input, fields] of nullCases) {
      try {
        parseGatewayInput(dto, input);
        throw new Error('Expected rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(GatewayInputError);
        expect((error as GatewayInputError).toPayload()).toEqual({
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Invalid input fields',
          details: { fields },
        });
      }
    }
  });

  it('throws when a DTO declares a reserved gateway key', () => {
    class ReservedUserInput {
      @IsString()
      declare user: string;
    }
    class ReservedRequestIdInput {
      @IsString()
      declare requestId: string;
    }
    class ReservedIdempotencyInput {
      @IsString()
      declare idempotencyKey: string;
    }
    expect(() => parseGatewayInput(ReservedUserInput, {})).toThrow(
      /reserved keys: user/,
    );
    expect(() => parseGatewayInput(ReservedRequestIdInput, {})).toThrow(
      /reserved keys: requestId/,
    );
    expect(() => parseGatewayInput(ReservedIdempotencyInput, {})).toThrow(
      /reserved keys: idempotencyKey/,
    );
  });

  const invalidCases: [new () => object, unknown][] = [
    [CreateUserInput, { email: 'a@b.c' }],
    [CreateUserInput, { username: 'a' }],
    [CreateUserInput, { username: 'a', email: 'invalid-secret' }],
    [CreateUserInput, { username: 'a'.repeat(256), email: 'a@b.c' }],
    [CreateUserInput, { username: 'x', email: 'a@b.c', unexpected: true }],
    [CreateUserInput, { body: { username: 'x', email: 'a@b.c' } }],
    [UpdateUserInput, { email: 'a@b.c' }],
    [UpdateUserInput, { id: '', email: 'a@b.c' }],
    [UpdateUserInput, { id: 'u1', firstName: '   ' }],
    [UpdateUserInput, { id: 'u1', username: 'other', email: 'a@b.c' }],
    [UpdateMyProfileInput, { userId: 'victim', locale: 'vi' }],
    [UpdateMyProfileInput, { firstName: ' ' }],
    [UpdateMyProfileInput, { lastName: 'a'.repeat(101) }],
    [UpdateMyProfileInput, { firstName: 'A\u0007n' }],
    [UpdateMyProfileInput, { avatarUrl: 'javascript:alert(1)' }],
    [UpdateMyProfileInput, { timezone: 'Not/AZone' }],
    [UpdateMyProfileInput, { avatarUrl: 'https://user:pass@example.com' }],
    [UpdateMyProfileInput, { locale: 'invalid_locale' }],
    [UpdateMyProfileInput, { phoneNumber: 'a'.repeat(101) }],
    [
      UpdateMyProfileInput,
      { avatarUrl: 'https://example.com/' + 'a'.repeat(2048) },
    ],
    [
      UpdateMyProfileInput,
      JSON.parse('{"__proto__":{"userId":"victim"},"locale":"vi"}'),
    ],
    [
      UpdateMyProfileInput,
      JSON.parse('{"constructor":{"prototype":{"admin":true}},"locale":"vi"}'),
    ],
    [UpdateMyProfileInput, { _atLeastOneField: true, locale: 'vi' }],
    [SetUserStatusInput, { enabled: true }],
    [SetUserStatusInput, { id: 'u1', enabled: 'yes' }],
    [SetUserStatusInput, { id: 'u1', enabled: true, unexpected: true }],
    [GetUserInput, { id: '' }],
    [GetUserInput, { id: 'a'.repeat(129) }],
    [GetUserInput, { params: { id: 'u1' } }],
    [SendPasswordResetInput, { id: '   ' }],
    [SendPasswordResetInput, { id: 'u1', extra: 1 }],
    [ListUsersInput, { offset: '-1' }],
    [ListUsersInput, { offset: '99999999999999999999999' }],
    [ListUsersInput, { limit: '0' }],
    [ListUsersInput, { limit: '101' }],
    [ListUsersInput, { limit: ['1', '2'] }],
    [ListUsersInput, { enabled: 'yes' }],
    [ListUsersInput, { query: { limit: '10' } }],
    [ListUsersInput, []],
    [UpdateMyProfileInput, null],
    [UpdateMyProfileInput, 'secret'],
  ];

  it.each(invalidCases)('rejects invalid input for %p: %j', (dto, input) => {
    try {
      parseGatewayInput(dto, input);
      throw new Error('Expected rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(GatewayInputError);
      const payload = (error as GatewayInputError).toPayload();
      expect(payload).toMatchObject({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      });
      expect(JSON.stringify(payload)).not.toContain('secret');
      expect(JSON.stringify(payload)).not.toContain('victim');
    }
  });
});
