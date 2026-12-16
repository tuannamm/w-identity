import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import type { UserStatus } from '../../domain/models/user-account';
const STATUSES: UserStatus[] = ['active', 'disabled'];

export class UserStatusResultError {
  @IsString() code!: string;
  @IsString() message!: string;
}
export class EnableUserResultData {
  @IsBoolean() ok!: boolean;
  @IsOptional() @IsBoolean() alreadyDone?: boolean;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsString() skipped?: string;
  @IsOptional() @IsString() reason?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => UserStatusResultError)
  error?: UserStatusResultError;
}
export class DisableUserResultData extends EnableUserResultData {
  @IsOptional() @IsIn(STATUSES) previousStatus?: UserStatus;
}
@IntegrationEvent({
  type: 'identity',
  action: 'disable_user_result',
  version: 1,
  data: DisableUserResultData,
})
export class DisableUserResultEvent extends BaseEvent<DisableUserResultData> {}
@IntegrationEvent({
  type: 'identity',
  action: 'enable_user_result',
  version: 1,
  data: EnableUserResultData,
})
export class EnableUserResultEvent extends BaseEvent<EnableUserResultData> {}
