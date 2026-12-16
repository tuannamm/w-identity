import { randomUUID } from 'node:crypto';
import {
  Global,
  Inject,
  Injectable,
  Module,
  type OnModuleInit,
} from '@nestjs/common';
import {
  getDatabaseConnectionToken,
  UnitOfWork,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import { ApplicationError } from '../application/errors/application-error';
import type { UserStatus } from '../domain/models/user-account';
import {
  IDENTITY_LEASE_MS,
  resolveIdentityLeaseMs,
} from './identity-lease.config';

export interface OperationReceipt {
  command: string;
  state?: 'pending' | 'done' | 'cancelled';
  leaseOwner?: string;
  leaseUntil?: Date;
  previousStatus?: UserStatus;
  resultPayload?: Record<string, unknown>;
}

const rejected = (code: string, message: string) => ({
  ok: false,
  error: { code, message },
});
const cancelled = () => rejected('CANCELLED', 'Operation cancelled');
const busy = () => rejected('BUSY_RETRY', 'Operation lease is still active');

function concurrentReceipt(): Error {
  const error = new Error('Concurrent operation receipt');
  Object.defineProperty(error, 'errorLabels', {
    value: ['TransientTransactionError'],
  });
  return error;
}

@Injectable()
export class OperationReceipts implements OnModuleInit {
  private leaseMs = IDENTITY_LEASE_MS;

  onModuleInit(): void {
    this.leaseMs = resolveIdentityLeaseMs();
  }

  constructor(
    @Inject(getDatabaseConnectionToken())
    private readonly db: DatabaseConnection,
    private readonly uow: UnitOfWork,
  ) {}
  private get collection() {
    return this.db.collection('operation_receipts');
  }

  async prepare(
    operationKey: string,
    command: string,
    expiresAt: string | undefined,
    previousStatus: () => Promise<UserStatus>,
    leaseOwner: string = randomUUID(),
    cancelsOperationKey?: string,
  ): Promise<OperationReceipt> {
    // The intent must survive rollback of the command's inbox/state transaction.
    const session = await this.db.startSession();
    try {
      return await session.withTransaction(async () => {
        const stored = await this.collection.findOne(
          { _id: operationKey as never },
          { session },
        );
        if (stored && stored.command !== command)
          throw new Error('Operation key belongs to another command');
        if (stored?.state === 'cancelled')
          return {
            ...stored,
            resultPayload: cancelled(),
          } as unknown as OperationReceipt;
        if (stored?.resultPayload) return stored as unknown as OperationReceipt;
        const now = new Date();
        if (stored?.state === 'pending') {
          if (stored.leaseOwner === leaseOwner && stored.leaseUntil > now)
            return stored as unknown as OperationReceipt;
          if (stored.leaseOwner !== leaseOwner && stored.leaseUntil > now)
            throw concurrentReceipt();
          const leaseUntil = new Date(now.getTime() + this.leaseMs);
          const claimed = await this.collection.updateOne(
            {
              _id: operationKey as never,
              state: 'pending',
              $or: [
                { leaseOwner },
                { leaseUntil: { $lte: now } },
                { leaseUntil: { $exists: false } },
              ],
            },
            { $set: { leaseOwner, leaseUntil } },
            { session },
          );
          if (!claimed.matchedCount) throw concurrentReceipt();
          return {
            ...stored,
            leaseOwner,
            leaseUntil,
          } as unknown as OperationReceipt;
        }
        let cancellationResult: Record<string, unknown> | undefined;
        if (
          cancelsOperationKey &&
          (!expiresAt || now.getTime() <= Date.parse(expiresAt))
        ) {
          if (
            cancelsOperationKey === operationKey ||
            command !== 'identity.enable_user'
          )
            throw new Error('Invalid cancellation operation key');
          const forward = await this.collection.findOne(
            { _id: cancelsOperationKey as never },
            { session },
          );
          if (forward && forward.command !== 'identity.disable_user')
            throw new Error('Cancellation key belongs to another command');
          if (forward?.state === 'pending' && forward.leaseUntil > now)
            return { command, resultPayload: busy() };
          if (forward?.state === 'cancelled') {
            if (!forward.cancellationResult)
              return { command, resultPayload: busy() };
            cancellationResult = forward.cancellationResult;
          } else {
            const reason = !forward
              ? 'FORWARD_NOT_STARTED'
              : forward.state === 'pending'
                ? 'AMBIGUOUS_PENDING'
                : forward.resultPayload?.ok !== true
                  ? 'FORWARD_NOT_CHANGED'
                  : forward.resultPayload.alreadyDone !== false
                    ? 'FORWARD_ALREADY_DISABLED'
                    : undefined;
            if (reason)
              cancellationResult = {
                ok: true,
                alreadyDone: true,
                enabled: false,
                reason,
                ...(reason === 'AMBIGUOUS_PENDING' ? { skipped: reason } : {}),
              };
            const cancellation = {
              state: 'cancelled',
              resultPayload: cancelled(),
              cancellationOperationKey: operationKey,
              ...(cancellationResult ? { cancellationResult } : {}),
            };
            if (!forward) {
              await this.collection.insertOne(
                {
                  _id: cancelsOperationKey as never,
                  operationKey: cancelsOperationKey,
                  command: 'identity.disable_user',
                  ...cancellation,
                  createdAt: now,
                },
                { session },
              );
            } else {
              const result = await this.collection.updateOne(
                {
                  _id: cancelsOperationKey as never,
                  state: forward.state,
                  ...(forward.state === 'pending'
                    ? {
                        $or: [
                          { leaseUntil: { $lte: now } },
                          { leaseUntil: { $exists: false } },
                        ],
                      }
                    : {}),
                },
                { $set: cancellation },
                { session },
              );
              if (!result.matchedCount) throw concurrentReceipt();
            }
          }
        }
        let receipt: OperationReceipt;
        try {
          receipt = cancellationResult
            ? { command, state: 'done', resultPayload: cancellationResult }
            : expiresAt && Date.now() > Date.parse(expiresAt)
              ? {
                  command,
                  state: 'done',
                  resultPayload: {
                    ok: false,
                    error: { code: 'EXPIRED', message: 'Command expired' },
                  },
                }
              : {
                  command,
                  state: 'pending',
                  previousStatus: await previousStatus(),
                  leaseOwner,
                  leaseUntil: new Date(Date.now() + this.leaseMs),
                };
        } catch (error) {
          if (
            !(error instanceof ApplicationError) ||
            error.code !== 'USER_NOT_FOUND'
          )
            throw error;
          receipt = {
            command,
            state: 'done',
            resultPayload: {
              ok: false,
              error: { code: error.code, message: error.message },
            },
          };
        }
        await this.collection.insertOne(
          {
            _id: operationKey as never,
            operationKey,
            ...receipt,
            createdAt: new Date(),
          },
          { session },
        );
        return receipt;
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000)
        throw concurrentReceipt();
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async resume(operationKey: string, leaseOwner: string): Promise<void> {
    // Read committed ownership immediately before each external call, without holding a Mongo lock.
    const receipt = await this.collection.findOne({
      _id: operationKey as never,
      state: 'pending',
      leaseOwner,
      leaseUntil: { $gt: new Date() },
    });
    if (!receipt)
      throw new ApplicationError('OPERATION_UNCERTAIN', 'Operation lease lost');
    // Retry a stale inbox snapshot before external effects, without locking out cancellation.
    const visible = await this.collection.findOne(
      {
        _id: operationKey as never,
        state: 'pending',
        leaseOwner,
        leaseUntil: receipt.leaseUntil,
      },
      { session: this.uow.currentSession() },
    );
    if (!visible) throw concurrentReceipt();
  }

  async finish(
    operationKey: string,
    resultPayload: object,
    leaseOwner: string,
    cancelsOperationKey?: string,
  ): Promise<void> {
    const result = await this.collection.updateOne(
      {
        _id: operationKey as never,
        state: 'pending',
        leaseOwner,
        leaseUntil: { $gt: new Date() },
      },
      { $set: { state: 'done', resultPayload } },
      { session: this.uow.currentSession() },
    );
    if (!result.matchedCount) throw concurrentReceipt();
    if (cancelsOperationKey) {
      const decision = await this.collection.updateOne(
        {
          _id: cancelsOperationKey as never,
          state: 'cancelled',
          cancellationOperationKey: operationKey,
        },
        { $set: { cancellationResult: resultPayload } },
        { session: this.uow.currentSession() },
      );
      if (!decision.matchedCount) throw concurrentReceipt();
    }
  }
}
@Global()
@Module({ providers: [OperationReceipts], exports: [OperationReceipts] })
export class OperationReceiptsModule {}
