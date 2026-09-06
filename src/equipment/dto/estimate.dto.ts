import { ArrayMinSize, IsArray, IsDateString, IsString } from "class-validator";

export class EstimateDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  equipmentIds!: string[];

  @IsDateString({ strict: true })
  startDate!: string;

  @IsDateString({ strict: true })
  endDate!: string;
}

