import { IsString, MaxLength } from 'class-validator';
import { IsNonBlank } from '@lib-infrastructure/gateway-rpc/worker';

export class SendPasswordResetInput {
  @IsString()
  @IsNonBlank()
  @MaxLength(128)
  declare id: string;
}
