export interface UserAccount {
  userId: string;
  username: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  enabled: boolean;
  emailVerified: boolean;
}
export type UserStatus = 'active' | 'disabled';
export const statusOf = (enabled: boolean): UserStatus =>
  enabled ? 'active' : 'disabled';
/** Minimal public view of an account, safe to show to any authenticated user. */
export interface DirectoryUser {
  userId: string;
  username: string;
  displayName: string;
}
export interface CreateAccount {
  username: string;
  email: string;
  firstName?: string;
  lastName?: string;
}
export type AccountPatch = Partial<
  Pick<CreateAccount, 'email' | 'firstName' | 'lastName'>
>;
export interface UserSearch {
  search?: string;
  enabled?: boolean;
  offset: number;
  limit: number;
}
