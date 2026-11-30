import { IsBoolean, IsString, MaxLength } from 'class-validator';
import { IsNonBlank } from '@lib-infrastructure/gateway-rpc/worker';

export class SetUserStatusInput {
  @IsString()
  @IsNonBlank()
  @MaxLength(128)
  declare id: string;

  @IsBoolean()
  declare enabled: boolean;
}
