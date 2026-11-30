import { IsString, MaxLength } from 'class-validator';
import { IsNonBlank } from '@lib-infrastructure/gateway-rpc/worker';

export class GetUserInput {
  @IsString()
  @IsNonBlank()
  @MaxLength(128)
  declare id: string;
}
