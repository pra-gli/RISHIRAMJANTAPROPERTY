import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AccountMode } from '../../../generated/prisma/enums.js';

export class UpdateProfileDto {
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  @IsOptional()
  fullName?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(150)
  @IsOptional()
  fullNameNepali?: string;

  @IsString()
  @MaxLength(10)
  @IsOptional()
  preferredLanguage?: string;

  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(500)
  @IsOptional()
  avatarUrl?: string;

  @IsString()
  @MaxLength(80)
  @IsOptional()
  province?: string;

  @IsString()
  @MaxLength(80)
  @IsOptional()
  district?: string;

  @IsString()
  @MaxLength(120)
  @IsOptional()
  municipality?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(35)
  @IsOptional()
  wardNumber?: number;

  @IsString()
  @MaxLength(200)
  @IsOptional()
  localityStreet?: string;
}

export class UpdateAccountModeDto {
  @IsEnum(AccountMode)
  activeMode!: AccountMode;
}
