import { temporaryPassword } from '../../infrastructure/temporary-password';
import { Inject, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CommandHandler, QueryHandler } from '@nestjs/cqrs';
import * as Commands from '../../application/commands/identity.commands';
import * as CommandHandlers from '../../application/commands/identity-command.handlers';
import * as Queries from '../../application/queries/identity.queries';
import * as QueryHandlers from '../../application/queries/identity-query.handlers';
import type { IdentityProviderPort } from '../../application/ports/identity-provider.port';
import type { UserRepositoryPort } from '../../application/ports/user-repository.port';
import { AuthorizationPolicy } from '../../application/security/authorization.policy';
import { IDENTITY_PROVIDER, USER_REPOSITORY } from '../../bootstrap/tokens';

// Nest adapters only register and inject the pure Application handlers.

@CommandHandler(Commands.CreateUserCommand)
export class NestCreateUserHandler extends CommandHandlers.CreateUserHandler {
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    auth: AuthorizationPolicy,
    @Inject(USER_REPOSITORY) profiles: UserRepositoryPort,
  ) {
    super(identity, auth, temporaryPassword, profiles);
  }
}

@CommandHandler(Commands.UpdateUserCommand)
export class NestUpdateUserHandler extends CommandHandlers.UpdateUserHandler {
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    auth: AuthorizationPolicy,
    @Inject(USER_REPOSITORY) profiles: UserRepositoryPort,
  ) {
    super(identity, auth, profiles);
  }
}

@CommandHandler(Commands.SetUserStatusCommand)
export class NestSetUserStatusHandler
  extends CommandHandlers.SetUserStatusHandler
{
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    auth: AuthorizationPolicy,
    @Inject(USER_REPOSITORY) profiles: UserRepositoryPort,
  ) {
    super(identity, auth, profiles);
  }
}

@CommandHandler(Commands.ResetPasswordCommand)
export class NestResetPasswordHandler
  extends CommandHandlers.ResetPasswordHandler
{
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    auth: AuthorizationPolicy,
    @Inject(USER_REPOSITORY) profiles: UserRepositoryPort,
  ) {
    super(identity, auth, temporaryPassword, profiles);
  }
}

@CommandHandler(Commands.UpdateMyProfileCommand)
export class NestUpdateMyProfileHandler
  extends CommandHandlers.UpdateMyProfileHandler
{
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    @Inject(USER_REPOSITORY) profiles: UserRepositoryPort,
    auth: AuthorizationPolicy,
  ) {
    super(identity, profiles, auth);
  }
}

@QueryHandler(Queries.ListUsersQuery)
export class NestListUsersHandler extends QueryHandlers.ListUsersHandler {
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    auth: AuthorizationPolicy,
  ) {
    super(identity, auth);
  }
}

@QueryHandler(Queries.ListDirectoryQuery)
export class NestListDirectoryHandler
  extends QueryHandlers.ListDirectoryHandler
{
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    auth: AuthorizationPolicy,
  ) {
    super(identity, auth);
  }
}

@QueryHandler(Queries.GetUserQuery)
export class NestGetUserHandler extends QueryHandlers.GetUserHandler {
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    @Inject(USER_REPOSITORY) profiles: UserRepositoryPort,
    auth: AuthorizationPolicy,
  ) {
    super(identity, profiles, auth);
  }
}

@QueryHandler(Queries.GetMeQuery)
export class NestGetMeHandler extends QueryHandlers.GetMeHandler {
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    @Inject(USER_REPOSITORY) profiles: UserRepositoryPort,
    auth: AuthorizationPolicy,
  ) {
    super(identity, profiles, auth);
  }
}

@QueryHandler(Queries.CountUsersByStatusQuery)
export class NestCountUsersByStatusHandler
  extends QueryHandlers.CountUsersByStatusHandler
{
  constructor(
    @Inject(IDENTITY_PROVIDER) identity: IdentityProviderPort,
    @Optional() config?: ConfigService,
  ) {
    // Empty by default: no caller may read the counts.
    super(
      identity,
      new Set(
        (config?.get<string>('DASHBOARD_SNAPSHOT_CALLERS') ?? '')
          .split(',')
          .map((caller) => caller.trim())
          .filter(Boolean),
      ),
    );
  }
}

export const IdentityCqrsHandlers = [
  NestCountUsersByStatusHandler,
  NestCreateUserHandler,
  NestUpdateUserHandler,
  NestSetUserStatusHandler,
  NestResetPasswordHandler,
  NestUpdateMyProfileHandler,
  NestListUsersHandler,
  NestListDirectoryHandler,
  NestGetUserHandler,
  NestGetMeHandler,
];
