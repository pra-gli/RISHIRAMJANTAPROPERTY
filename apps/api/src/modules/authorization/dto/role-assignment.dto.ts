import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export const SYSTEM_ROLE_CODES = [
  'BROKER',
  'STAFF',
  'ADMIN',
  'SUPER_ADMIN',
] as const;

export type SystemRoleCode = (typeof SYSTEM_ROLE_CODES)[number];

export class AssignRoleDto {
  @IsIn(SYSTEM_ROLE_CODES)
  roleCode!: SystemRoleCode;

  @IsUUID()
  @IsOptional()
  branchId?: string;

  @IsDateString()
  @IsOptional()
  expiresAt?: string;
}

export class RevokeRoleDto {
  @IsString()
  @MinLength(3)
  @MaxLength(255)
  @IsOptional()
  reason?: string;
}
