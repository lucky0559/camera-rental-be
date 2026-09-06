import { Type } from "class-transformer";
import { ArrayMinSize, IsArray, IsBoolean, IsEmail, IsInt, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, Min } from "class-validator";

export class CreateBookingRequestDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  equipmentIds!: string[];

  @IsString()
  startDate!: string;

  @IsString()
  endDate!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  customerName!: string;

  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  mobile!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  company?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  intendedUse!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  customerNote?: string;

  @IsOptional()
  @Matches(/^\d{2}:\d{2}$/)
  preferredPickupTime?: string;

  @IsBoolean()
  termsAccepted!: boolean;

  @IsBoolean()
  privacyAccepted!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  honeypot?: string;
}

export class RejectBookingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(600)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1200)
  internalNote?: string;
}

export class BookingEstimateAdjustmentDto {
  @Type(() => Number)
  @IsInt()
  @Min(-100000000)
  adjustmentMinor!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(600)
  reason!: string;
}

export class RentalActionDto {
  @IsOptional()
  @IsString()
  @MaxLength(1200)
  note?: string;

  @IsOptional()
  condition?: Record<string, unknown>;
}
