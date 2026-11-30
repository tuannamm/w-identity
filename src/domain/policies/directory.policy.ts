import type { DirectoryUser, UserAccount } from '../models/user-account';

/** "firstName lastName" trimmed; falls back to the username when both are empty. */
export function toDirectoryUser(account: UserAccount): DirectoryUser {
  const fullName = [account.firstName, account.lastName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return {
    userId: account.userId,
    username: account.username,
    displayName: fullName || account.username,
  };
}

/**
 * Keycloak's `search` is prefix-based unless wrapped in `*`. The directory means
 * "contains", and user-typed `*` must not widen the match, so strip then wrap.
 * Returns undefined when nothing searchable is left.
 */
export function toContainsSearch(term: string | undefined) {
  const clean = term?.replaceAll('*', '').trim();
  return clean ? `*${clean}*` : undefined;
}
