import type {
  AccountPatch,
  CreateAccount,
  UserAccount,
  UserSearch,
} from '../../domain/models/user-account';
export interface IdentityProviderPort {
  create(input: CreateAccount): Promise<UserAccount>;
  /** Exact (case-insensitive) username match; null when absent. */
  findByUsername(username: string): Promise<UserAccount | null>;
  get(userId: string): Promise<UserAccount>;
  list(input: UserSearch): Promise<UserAccount[]>;
  /** Number of accounts matching the same filters as `list` (no paging). */
  count(input: Pick<UserSearch, 'search' | 'enabled'>): Promise<number>;
  /** Accounts that exist among `ids`; unknown ids are skipped, order follows `ids`. */
  getMany(ids: readonly string[]): Promise<UserAccount[]>;
  /** Enabled human accounts with paging applied after filtering. */
  listDirectory(
    input: UserSearch,
  ): Promise<{ items: UserAccount[]; total: number }>;
  getManyDirectory(ids: readonly string[]): Promise<UserAccount[]>;
  update(userId: string, input: AccountPatch): Promise<void>;
  setEnabled(userId: string, enabled: boolean): Promise<void>;
  logout(userId: string): Promise<void>;
  /** Sets a password that Keycloak forces the user to change at first login. */
  setTemporaryPassword(userId: string, password: string): Promise<void>;
  sendPasswordReset(userId: string): Promise<void>;
}
