import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  AccountStatus,
  UserCategory,
} from '../../../generated/prisma/enums.js';

export class QueryUsersDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit = 20;

  @IsString()
  @MaxLength(100)
  @IsOptional()
  search?: string;

  @IsEnum(AccountStatus)
  @IsOptional()
  status?: AccountStatus;

  @IsEnum(UserCategory)
  @IsOptional()
  userCategory?: UserCategory;
}

export const ADMIN_MANAGED_STATUSES = [
  AccountStatus.ACTIVE,
  AccountStatus.SUSPENDED,
  AccountStatus.DEACTIVATED,
] as const;

export class AdminUpdateUserStatusDto {
  @IsIn(ADMIN_MANAGED_STATUSES)
  status!: (typeof ADMIN_MANAGED_STATUSES)[number];

  @IsString()
  @MinLength(5)
  @MaxLength(300)
  reason!: string;
}
