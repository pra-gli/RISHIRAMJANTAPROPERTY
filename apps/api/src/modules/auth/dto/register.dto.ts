import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AccountMode } from '../../../generated/prisma/enums.js';

export class RegisterDto {
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  fullName!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(150)
  @IsOptional()
  fullNameNepali?: string;

  @IsEmail()
  @MaxLength(255)
  @IsOptional()
  email?: string;

  @IsString()
  @MinLength(7)
  @MaxLength(20)
  @IsOptional()
  phone?: string;

  @IsString()
  @MinLength(10)
  @MaxLength(128)
  password!: string;

  @IsEnum(AccountMode)
  @IsOptional()
  preferredMode?: AccountMode;

  @IsString()
  @MaxLength(10)
  @IsOptional()
  preferredLanguage?: string;
}
