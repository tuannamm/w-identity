import { IsString, MaxLength } from 'class-validator';
import {
  IsNonBlank,
  OptionalField,
} from '@lib-infrastructure/gateway-rpc/worker';
import { IsLegacyEmail } from './validators';

export class CreateUserInput {
  @IsString()
  @IsNonBlank()
  @MaxLength(255)
  declare username: string;

  @IsString()
  @IsNonBlank()
  @MaxLength(255)
  @IsLegacyEmail()
  declare email: string;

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
