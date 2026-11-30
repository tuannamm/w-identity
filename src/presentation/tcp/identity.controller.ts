import { Controller, Logger, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { MessagePattern } from '@nestjs/microservices';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import {
  CurrentActor,
  GatewayInput,
  NoInput,
  RequestId,
} from '@lib-infrastructure/gateway-rpc/worker';
import * as Commands from '../../application/commands/identity.commands';
import * as Queries from '../../application/queries/identity.queries';
import type { Actor } from '../../application/security/actor';
import { CreateUserInput } from './dto/create-user.input';
import { GetUserInput } from './dto/get-user.input';
import { ListDirectoryInput } from './dto/list-directory.input';
import { ListUsersInput } from './dto/list-users.input';
import { SendPasswordResetInput } from './dto/send-password-reset.input';
import { SetUserStatusInput } from './dto/set-user-status.input';
import { UpdateMyProfileInput } from './dto/update-my-profile.input';
import { UpdateUserInput } from './dto/update-user.input';
import { IdentityErrorFilter } from './filters/identity-error.filter';

const toActor = (actor: GatewayActor): Actor => ({
  userId: actor.userId,
  issuer: actor.issuer,
});

@Controller()
@UseFilters(IdentityErrorFilter)
export class IdentityController {
  private readonly logger = new Logger('Identity');

  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  private async run(
    operation: string,
    actor: GatewayActor,
    requestId: string | undefined,
    target: string,
    action: () => Promise<unknown>,
  ) {
    const result = await action();
    this.logger.log(
      JSON.stringify({
        requestId,
        actor: actor.userId,
        operation,
        target,
        result: 'success',
      }),
    );
    return result;
  }

  @MessagePattern('identity.users.create')
  create(
    @GatewayInput(CreateUserInput) input: CreateUserInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    return this.run(
      'identity.users.create',
      actor,
      requestId,
      actor.userId,
      () =>
        this.commands.execute(
          new Commands.CreateUserCommand({ ...input }, toActor(actor)),
        ),
    );
  }

  @MessagePattern('identity.users.list')
  list(
    @GatewayInput(ListUsersInput) input: ListUsersInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    return this.run(
      'identity.users.list',
      actor,
      requestId,
      actor.userId,
      () =>
        this.queries.execute(
          new Queries.ListUsersQuery({ ...input }, toActor(actor)),
        ),
    );
  }

  @MessagePattern('identity.directory.list')
  directory(
    @GatewayInput(ListDirectoryInput) input: ListDirectoryInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    return this.run(
      'identity.directory.list',
      actor,
      requestId,
      actor.userId,
      () =>
        this.queries.execute(
          new Queries.ListDirectoryQuery({ ...input }, toActor(actor)),
        ),
    );
  }

  @MessagePattern('identity.users.get')
  get(
    @GatewayInput(GetUserInput) input: GetUserInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    return this.run('identity.users.get', actor, requestId, input.id, () =>
      this.queries.execute(
        new Queries.GetUserQuery({ userId: input.id }, toActor(actor)),
      ),
    );
  }

  @MessagePattern('identity.users.update')
  update(
    @GatewayInput(UpdateUserInput) input: UpdateUserInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    const { id, ...patch } = input;
    return this.run('identity.users.update', actor, requestId, id, () =>
      this.commands.execute(
        new Commands.UpdateUserCommand({ userId: id, patch }, toActor(actor)),
      ),
    );
  }

  @MessagePattern('identity.users.setStatus')
  status(
    @GatewayInput(SetUserStatusInput) input: SetUserStatusInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    return this.run(
      'identity.users.setStatus',
      actor,
      requestId,
      input.id,
      () =>
        this.commands.execute(
          new Commands.SetUserStatusCommand(
            { userId: input.id, enabled: input.enabled },
            toActor(actor),
          ),
        ),
    );
  }

  @MessagePattern('identity.users.sendPasswordReset')
  reset(
    @GatewayInput(SendPasswordResetInput) input: SendPasswordResetInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    return this.run(
      'identity.users.sendPasswordReset',
      actor,
      requestId,
      input.id,
      () =>
        this.commands.execute(
          new Commands.SendPasswordResetEmailCommand(
            { userId: input.id },
            toActor(actor),
          ),
        ),
    );
  }

  @MessagePattern('identity.me.get')
  @NoInput()
  me(
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    return this.run('identity.me.get', actor, requestId, actor.userId, () =>
      this.queries.execute(new Queries.GetMeQuery(toActor(actor))),
    );
  }

  @MessagePattern('identity.me.updateProfile')
  profile(
    @GatewayInput(UpdateMyProfileInput) input: UpdateMyProfileInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId?: string,
  ) {
    return this.run(
      'identity.me.updateProfile',
      actor,
      requestId,
      actor.userId,
      () =>
        this.commands.execute(
          new Commands.UpdateMyProfileCommand({ ...input }, toActor(actor)),
        ),
    );
  }
}
