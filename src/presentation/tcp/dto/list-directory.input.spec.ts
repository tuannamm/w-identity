import { GatewayInputError } from '@lib-infrastructure/gateway-rpc';
import { parseGatewayInput } from '@lib-infrastructure/gateway-rpc/worker';
import { ListDirectoryInput } from './list-directory.input';

const parse = (query: unknown) => parseGatewayInput(ListDirectoryInput, query);

describe('ListDirectoryInput', () => {
  it('defaults to page 1, limit 10', () => {
    expect({ ...parse({}) }).toEqual({ page: 1, limit: 10 });
  });

  it('parses page, limit and search from strings or integers', () => {
    expect({ ...parse({ page: '3', limit: '100', search: 'ann' }) }).toEqual({
      page: 3,
      limit: 100,
      search: 'ann',
    });
    expect({ ...parse({ page: 2, limit: 25 }) }).toEqual({
      page: 2,
      limit: 25,
    });
  });

  it('treats undefined optional fields as absent and strips reserved metadata', () => {
    const parsed = parse({
      page: undefined,
      limit: undefined,
      search: undefined,
      ids: undefined,
      user: { sub: 'alice', iss: 'issuer' },
      requestId: 'req-1',
      idempotencyKey: 'idem-1',
    });
    expect({ ...parsed }).toEqual({ page: 1, limit: 10 });
    expect('search' in parsed).toBe(false);
    expect('ids' in parsed).toBe(false);
    expect('user' in parsed).toBe(false);
    expect('requestId' in parsed).toBe(false);
    expect('idempotencyKey' in parsed).toBe(false);
  });

  it.each<[unknown, string[]]>([
    [{ page: '0' }, ['page']],
    [{ page: '-1' }, ['page']],
    [{ page: 'x' }, ['page']],
    [{ page: ['1', '2'] }, ['page']],
    [{ page: '99999999999999999999999' }, ['page']],
    [{ page: null }, ['page']],
    [{ limit: '0' }, ['limit']],
    [{ limit: '101' }, ['limit']],
    [{ limit: '1.5' }, ['limit']],
    [{ limit: null }, ['limit']],
    [{ search: '' }, ['search']],
    [{ search: '   ' }, ['search']],
    [{ search: 'a'.repeat(101) }, ['search']],
    [{ search: ['a', 'b'] }, ['search']],
    [{ search: null }, ['search']],
    [{ ids: '' }, ['ids']],
    [{ ids: ['a', ''] }, ['ids']],
    [{ ids: [] }, ['ids']],
    [{ ids: null }, ['ids']],
    [{ ids: [undefined] }, ['ids']],
    [{ ids: ['a'.repeat(101)] }, ['ids']],
    [{ ids: Array.from({ length: 101 }, (_, i) => `id${i}`) }, ['ids']],
    [{ unknown: '1' }, ['unknown']],
    [{ enabled: 'false' }, ['enabled']],
    [{ query: { page: '1' } }, ['query']],
    [JSON.parse('{"__proto__":{"polluted":true}}'), ['__proto__']],
  ])('rejects %j with fields %j', (query, fields) => {
    try {
      parse(query);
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
  });

  it('accepts search of exactly 100 chars', () => {
    expect(parse({ search: 'a'.repeat(100) }).search).toHaveLength(100);
  });

  it('accepts one id as a string, repeated ids as an array, up to 100', () => {
    expect(parse({ ids: 'abc' }).ids).toEqual(['abc']);
    expect(parse({ ids: ['a', 'b'] }).ids).toEqual(['a', 'b']);
    const hundred = Array.from({ length: 100 }, (_, i) => `id${i}`);
    expect(parse({ ids: hundred }).ids).toHaveLength(100);
  });
});
