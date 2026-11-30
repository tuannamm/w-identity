import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  IsNonBlank,
  OptionalField,
  PageQuery,
  ToArray,
} from '@lib-infrastructure/gateway-rpc/worker';

/** Input of `identity.directory.list` (GET /directory/users). */
export class ListDirectoryInput extends PageQuery({
  defaultLimit: 10,
  maxLimit: 100,
}) {
  @OptionalField()
  @IsString()
  @IsNonBlank()
  @MaxLength(100)
  declare search?: string;

  @OptionalField()
  @ToArray()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(100, { each: true })
  declare ids?: string[];
}
