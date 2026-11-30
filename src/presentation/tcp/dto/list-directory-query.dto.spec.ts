import { parseInput } from './parse-input';
import { ListDirectoryQueryDto } from './list-directory-query.dto';

const parse = (query: unknown) => parseInput(ListDirectoryQueryDto, query);

describe('ListDirectoryQueryDto', () => {
  it('defaults to page 1, limit 10', () => {
    expect({ ...parse({}) }).toEqual({ page: 1, limit: 10 });
  });

  it('parses page, limit and search', () => {
    expect({ ...parse({ page: '3', limit: '100', search: 'ann' }) }).toEqual({
      page: 3,
      limit: 100,
      search: 'ann',
    });
  });

  it.each([
    [{ page: '0' }],
    [{ page: '-1' }],
    [{ page: 'x' }],
    [{ page: ['1', '2'] }],
    [{ limit: '0' }],
    [{ limit: '101' }],
    [{ limit: '1.5' }],
    [{ search: '' }],
    [{ search: '   ' }],
    [{ search: 'a'.repeat(101) }],
    [{ search: ['a', 'b'] }],
    [{ ids: '' }],
    [{ ids: ['a', ''] }],
    [{ ids: [] }],
    [{ ids: ['a'.repeat(101)] }],
    [{ ids: Array.from({ length: 101 }, (_, i) => `id${i}`) }],
    [{ unknown: '1' }],
    [{ enabled: 'false' }],
  ])('rejects %j', (query) => {
    expect(() => parse(query)).toThrow();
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
