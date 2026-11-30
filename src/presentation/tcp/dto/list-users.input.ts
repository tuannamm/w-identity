import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  IsNonBlank,
  OptionalField,
  ToInt,
} from '@lib-infrastructure/gateway-rpc/worker';

export class ListUsersInput {
  @ToInt()
  @IsInt()
  @Min(0)
  offset = 0;

  @ToInt()
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;

  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(255)
  declare search?: string;

  @OptionalField()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  declare enabled?: boolean;
}
