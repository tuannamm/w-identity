import { DatabaseError } from '@lib-infrastructure/database';
import type { GatewayRpcError } from '@lib-infrastructure/gateway-rpc';
import {
  createGatewayErrorFilter,
  statusFromTable,
} from '@lib-infrastructure/gateway-rpc/worker';
import { ApplicationError } from '../../../application/errors/application-error';
import { DomainError } from '../../../domain/errors/domain-error';

const STATUS: Record<ApplicationError['code'], number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_ERROR: 400,
  USER_NOT_FOUND: 404,
  ACCOUNT_CONFLICT: 409,
  DEPENDENCY_UNAVAILABLE: 503,
  DEPENDENCY_FORBIDDEN: 503,
  OPERATION_UNCERTAIN: 502,
  ACCOUNT_DISABLED_SESSION_FAILED: 502,
  ACCOUNT_CREATED_PASSWORD_FAILED: 502,
};

const statusOf = statusFromTable(STATUS);

export function mapIdentityError(error: unknown): GatewayRpcError | undefined {
  if (error instanceof DomainError) {
    return error.code === 'ACCOUNT_DISABLED'
      ? { statusCode: 403, code: 'FORBIDDEN', message: error.message }
      : { statusCode: 400, code: 'VALIDATION_ERROR', message: error.message };
  }
  if (error instanceof DatabaseError) {
    return { statusCode: 503, code: error.code, message: error.message };
  }
  if (error instanceof ApplicationError) {
    return {
      statusCode: statusOf(error.code),
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  }
  return undefined;
}

export const IdentityErrorFilter = createGatewayErrorFilter({
  service: 'identity service',
  map: mapIdentityError,
});
