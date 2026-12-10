import type { UserSearch } from '../../domain/models/user-account';
import type { Actor } from '../security/actor';

export class ListUsersQuery {
  constructor(
    readonly input: UserSearch,
    readonly actor: Actor,
  ) {}
}

export class GetUserQuery {
  constructor(
    readonly input: { userId: string },
    readonly actor: Actor,
  ) {}
}

export interface DirectorySearch {
  search?: string;
  /** When present the lookup is by id: no paging, unknown ids are skipped. */
  ids?: string[];
  page: number;
  limit: number;
}

export class ListDirectoryQuery {
  constructor(
    readonly input: DirectorySearch,
    readonly actor: Actor,
  ) {}
}

export class GetMeQuery {
  constructor(readonly actor: Actor) {}
}

export class CountUsersByStatusQuery {
  constructor(readonly callerId: string) {}
}
