import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { IsNonBlank } from './validators';

const integer = (value: unknown) =>
  typeof value === 'string' && value.length <= 10 && /^\d+$/.test(value)
    ? Number(value)
    : Number.NaN;
// `?ids=a&ids=b` reaches us as an array, `?ids=a` as a single string.
const toList = (value: unknown) =>
  value === undefined ? undefined : Array.isArray(value) ? value : [value];

/** Query of `identity.directory.list` (GET /directory/users). */
export class ListDirectoryQueryDto {
  @Transform(({ value }) => integer(value))
  @IsInt()
  @Min(1)
  page = 1;

  @Transform(({ value }) => integer(value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 10;

  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNonBlank()
  @MaxLength(100)
  declare search?: string;

  @Transform(({ value }) => toList(value))
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(100, { each: true })
  declare ids?: string[];
}
