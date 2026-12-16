import { randomUUID } from 'node:crypto';
import { Controller, Inject } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import { Payload } from '@nestjs/microservices';
import { RequestContext } from '@lib-infrastructure/core';
import {
  ConsumedCommand,
  type ConsumedCommandEnvelope,
} from '@lib-infrastructure/events';
import { IsISO8601, IsString, Matches, ValidateIf } from 'class-validator';
import { IDENTITY_PROVIDER, USER_REPOSITORY } from '../../bootstrap/tokens';
import type { IdentityProviderPort } from '../../application/ports/identity-provider.port';
import type { UserRepositoryPort } from '../../application/ports/user-repository.port';
import { setUserStatus } from '../../application/commands/identity-command.handlers';
import { type UserAccount, statusOf } from '../../domain/models/user-account';
import {
  DisableUserResultEvent,
  EnableUserResultEvent,
} from '../../infrastructure/events/user-status-result.events';
import { OperationReceipts } from '../../infrastructure/operation-receipts';
import { ApplicationError } from '../../application/errors/application-error';

class UserStatusData {
  @IsString() @Matches(/\S/) userId!: string;
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Matches(/\S/)
  operationKey?: string;
  @ValidateIf((_object, value) => value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}T/)
  expiresAt?: string;
}
class EnableUserData extends UserStatusData {
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Matches(/\S/)
  cancelsOperationKey?: string;
}
@Controller()
export class UserStatusCommandsController {
  constructor(
    @Inject(IDENTITY_PROVIDER) private readonly identity: IdentityProviderPort,
    @Inject(USER_REPOSITORY) private readonly profiles: UserRepositoryPort,
    private readonly events: EventBus,
    private readonly receipts: OperationReceipts,
  ) {}
  @ConsumedCommand({
    pattern: 'identity.disable_user',
    version: 1,
    data: UserStatusData,
  })
  async disable(
    @Payload() envelope: ConsumedCommandEnvelope<UserStatusData>,
  ): Promise<void> {
    await this.setStatus(envelope, false);
  }
  @ConsumedCommand({
    pattern: 'identity.enable_user',
    version: 1,
    data: EnableUserData,
  })
  async enable(
    @Payload() envelope: ConsumedCommandEnvelope<EnableUserData>,
  ): Promise<void> {
    await this.setStatus(envelope, true);
  }
  private async setStatus(
    envelope: ConsumedCommandEnvelope<UserStatusData>,
    enabled: boolean,
  ): Promise<void> {
    const { userId, operationKey, expiresAt } = envelope.data;
    const cancelsOperationKey = enabled
      ? (envelope.data as EnableUserData).cancelsOperationKey
      : undefined;
    const leaseOwner = envelope.id ?? envelope.causationId ?? randomUUID();
    const command = enabled ? 'identity.enable_user' : 'identity.disable_user';
    const publish = (data: any) =>
      RequestContext.run(
        {
          ...RequestContext.current(),
          requestId: envelope.correlationId,
          causationId: envelope.causationId,
        },
        () => {
          this.events.publish(
            enabled
              ? new EnableUserResultEvent(data)
              : new DisableUserResultEvent(data),
          );
        },
      );
    if (
      cancelsOperationKey &&
      (!operationKey || cancelsOperationKey === operationKey)
    ) {
      publish({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Cancellation requires a distinct operationKey',
        },
      });
      return;
    }
    let original: UserAccount | undefined;
    const receipt = operationKey
      ? await this.receipts.prepare(
          operationKey,
          command,
          expiresAt,
          async () => {
            original = await this.identity.get(userId);
            return statusOf(original.enabled);
          },
          leaseOwner,
          cancelsOperationKey,
        )
      : undefined;
    if (receipt?.resultPayload) {
      publish(receipt.resultPayload);
      return;
    }
    if (!receipt && expiresAt && Date.now() > Date.parse(expiresAt)) {
      publish({
        ok: false,
        error: { code: 'EXPIRED', message: 'Command expired' },
      });
      return;
    }
    const beforeKeycloak = operationKey
      ? () => this.receipts.resume(operationKey, leaseOwner)
      : undefined;
    let data: object;
    try {
      const account = await setUserStatus(
        this.identity,
        this.profiles,
        userId,
        enabled,
        original,
        receipt?.previousStatus === undefined
          ? undefined
          : receipt.previousStatus === 'active',
        beforeKeycloak,
      );
      let enableApplied =
        (receipt?.previousStatus ?? statusOf(account.enabled)) === 'disabled';
      if (cancelsOperationKey) {
        await beforeKeycloak?.();
        const verified = await this.identity.get(userId);
        if (!verified.enabled) {
          await beforeKeycloak?.();
          await this.identity.setEnabled(userId, true);
          enableApplied = true;
        }
      }
      data = {
        ok: true,
        ...(cancelsOperationKey
          ? {
              enabled: enableApplied,
              reason: enableApplied ? 'FORWARD_CHANGED' : 'ALREADY_ENABLED',
            }
          : {}),
        alreadyDone:
          (receipt?.previousStatus ?? statusOf(account.enabled)) ===
          statusOf(enabled),
        ...(!enabled
          ? {
              previousStatus:
                receipt?.previousStatus ?? statusOf(account.enabled),
            }
          : {}),
      };
    } catch (error) {
      if (
        !(error instanceof ApplicationError) ||
        error.code !== 'USER_NOT_FOUND'
      )
        throw error;
      data = {
        ok: false,
        ...(cancelsOperationKey ? { enabled: false, reason: error.code } : {}),
        error: { code: error.code, message: error.message },
      };
    }
    if (operationKey)
      await this.receipts.finish(
        operationKey,
        data,
        leaseOwner,
        cancelsOperationKey,
      );
    publish(data);
  }
}
