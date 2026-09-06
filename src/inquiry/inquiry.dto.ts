import { Type } from "class-transformer";
import { IsBoolean, IsEmail, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from "class-validator";
import { InquiryStatus } from "../core/in-memory.store";

export class CreateInquiryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  mobile?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  subject!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  message!: string;

  @IsBoolean()
  privacyAccepted!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  honeypot?: string;
}

export class UpdateInquiryDto {
  @IsOptional()
  @IsEnum(["NEW", "OPEN", "RESOLVED", "SPAM"])
  status?: InquiryStatus;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  assignedTo?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version?: number;
}
