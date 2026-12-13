import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { IsIn, IsInt, IsNotEmpty, IsString, Min } from 'class-validator';
import type { UserStatus } from '../../domain/models/user-account';

const STATUSES: UserStatus[] = ['active', 'disabled'];

export class UserCreatedData {
  @IsString() @IsNotEmpty() userId!: string;
  @IsIn(STATUSES) status!: UserStatus;
  @IsInt() @Min(1) entityVersion!: number;
}

export class UserStatusChangedData extends UserCreatedData {
  @IsIn(STATUSES) previousStatus!: UserStatus;
}

@IntegrationEvent({
  type: 'user',
  action: 'created',
  version: 1,
  data: UserCreatedData,
})
export class UserCreatedEvent extends BaseEvent<UserCreatedData> {}

@IntegrationEvent({
  type: 'user',
  action: 'status_changed',
  version: 1,
  data: UserStatusChangedData,
})
export class UserStatusChangedEvent extends BaseEvent<UserStatusChangedData> {}

export class UserPasswordResetData {
  @IsString() @IsNotEmpty() userId!: string;
}

@IntegrationEvent({
  type: 'user',
  action: 'password_reset',
  version: 1,
  data: UserPasswordResetData,
  activity: ({ userId }: UserPasswordResetData) => ({
    target: { type: 'user', id: userId, label: userId },
  }),
})
export class UserPasswordResetEvent extends BaseEvent<UserPasswordResetData> {}
