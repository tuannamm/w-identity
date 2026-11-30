import { toContainsSearch, toDirectoryUser } from './directory.policy';

const base = {
  userId: 'u1',
  username: 'alice',
  enabled: true,
  emailVerified: false,
};

describe('directory policy', () => {
  it('displayName is "first last" trimmed, else username', () => {
    expect(
      toDirectoryUser({ ...base, firstName: ' Alice ', lastName: 'Nguyen' }),
    ).toEqual({ userId: 'u1', username: 'alice', displayName: 'Alice Nguyen' });
    expect(toDirectoryUser({ ...base, firstName: 'Alice' }).displayName).toBe(
      'Alice',
    );
    expect(toDirectoryUser({ ...base, lastName: 'Nguyen' }).displayName).toBe(
      'Nguyen',
    );
    expect(
      toDirectoryUser({ ...base, firstName: ' ', lastName: '' }).displayName,
    ).toBe('alice');
    expect(toDirectoryUser(base).displayName).toBe('alice');
  });

  it('never leaks email or flags', () => {
    expect(
      Object.keys(toDirectoryUser({ ...base, email: 'a@b.c' })).sort(),
    ).toEqual(['displayName', 'userId', 'username']);
  });

  it('search becomes a "contains" pattern and user wildcards are stripped', () => {
    expect(toContainsSearch('ali')).toBe('*ali*');
    expect(toContainsSearch(' a*li ')).toBe('*ali*');
    expect(toContainsSearch('***')).toBeUndefined();
    expect(toContainsSearch(undefined)).toBeUndefined();
  });
});
