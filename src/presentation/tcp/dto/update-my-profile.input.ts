import { IsString, Matches, MaxLength } from 'class-validator';
import {
  IsNonBlank,
  OptionalField,
  RequireAtLeastOne,
} from '@lib-infrastructure/gateway-rpc/worker';
import { NO_CONTROL_CHARACTERS } from '../../../domain/policies/profile.policy';
import { IsLocaleTag, IsSafeAvatarUrl, IsTimezone } from './validators';

@RequireAtLeastOne(
  'avatarUrl',
  'phoneNumber',
  'timezone',
  'locale',
  'firstName',
  'lastName',
)
export class UpdateMyProfileInput {
  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(2048)
  @IsSafeAvatarUrl()
  declare avatarUrl?: string;

  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(100)
  declare phoneNumber?: string;

  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(100)
  @IsTimezone()
  declare timezone?: string;

  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(100)
  @IsLocaleTag()
  declare locale?: string;

  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(100)
  @Matches(NO_CONTROL_CHARACTERS)
  declare firstName?: string;

  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(100)
  @Matches(NO_CONTROL_CHARACTERS)
  declare lastName?: string;
}
