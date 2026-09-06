import { Type } from "class-transformer";
import { IsEmail, IsInt, IsOptional, IsString, MaxLength, Min } from "class-validator";

export class UpdateSettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  businessTimezone?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  minRentalDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxAdvanceDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  bookingLeadDays?: number;

  @IsOptional()
  @IsEmail()
  contactEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  senderName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  termsVersion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  termsUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  privacyUrl?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version?: number;
}
