import { Type } from "class-transformer";
import { ArrayMinSize, IsArray, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from "class-validator";
import { AvailabilityBlockType } from "../core/in-memory.store";

export class AvailabilityCheckDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  equipmentIds!: string[];

  @IsString()
  startDate!: string;

  @IsString()
  endDate!: string;

  @IsOptional()
  @IsString()
  excludeBookingId?: string;
}

export class AvailabilityBlockDto {
  @IsString()
  @IsNotEmpty()
  startDate!: string;

  @IsString()
  @IsNotEmpty()
  endDate!: string;

  @IsEnum(["MAINTENANCE", "OWNER_BLOCK", "REPAIR", "OTHER"])
  type!: AvailabilityBlockType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(400)
  reason!: string;
}

export class AvailabilityBlockUpdateDto {
  @IsOptional()
  @IsString()
  startDate?: string;

  @IsOptional()
  @IsString()
  endDate?: string;

  @IsOptional()
  @IsEnum(["MAINTENANCE", "OWNER_BLOCK", "REPAIR", "OTHER"])
  type?: AvailabilityBlockType;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  reason?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version?: number;
}
