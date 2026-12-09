import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { IsInt, IsNotEmpty, IsString, Min } from 'class-validator';

export class UserProfileUpdatedData {
  @IsString() @IsNotEmpty() userId!: string;
  @IsString() @IsNotEmpty() displayName!: string;
  @IsString() @IsNotEmpty() username!: string;
  @IsInt() @Min(1) profileVersion!: number;
}

@IntegrationEvent({
  type: 'user',
  action: 'profile_updated',
  version: 1,
  data: UserProfileUpdatedData,
})
export class UserProfileUpdatedEvent extends BaseEvent<UserProfileUpdatedData> {}
