import { IsString, MaxLength } from 'class-validator';
import {
  IsNonBlank,
  OptionalField,
  RequireAtLeastOne,
} from '@lib-infrastructure/gateway-rpc/worker';
import { IsLegacyEmail } from './validators';

@RequireAtLeastOne('email', 'firstName', 'lastName')
export class UpdateUserInput {
  @IsString()
  @IsNonBlank()
  @MaxLength(128)
  declare id: string;

  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(255)
  @IsLegacyEmail()
  declare email?: string;

  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(255)
  declare firstName?: string;

  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(255)
  declare lastName?: string;
}
