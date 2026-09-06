import { BadRequestException } from "@nestjs/common";

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MILLISECONDS_PER_DAY = 86_400_000;

export interface DateRange {
  startDate: string;
  endDate: string;
  chargeableDays: number;
}

export function parseDateOnly(value: string, field = "date"): Date {
  if (!DATE_ONLY_PATTERN.test(value)) {
    throw new BadRequestException({ code: "INVALID_DATE", message: `${field} must use YYYY-MM-DD.` });
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException({ code: "INVALID_DATE", message: `${field} is not a valid calendar date.` });
  }
  return parsed;
}

export function normalizeDateRange(startDate: string, endDate: string): DateRange {
  const start = parseDateOnly(startDate, "startDate");
  const end = parseDateOnly(endDate, "endDate");
  const chargeableDays = Math.floor((end.getTime() - start.getTime()) / MILLISECONDS_PER_DAY) + 1;
  if (chargeableDays < 1) {
    throw new BadRequestException({ code: "INVALID_DATE_RANGE", message: "endDate must be on or after startDate." });
  }
  return { startDate, endDate, chargeableDays };
}

export function datesOverlap(
  leftStart: string,
  leftEnd: string,
  rightStart: string,
  rightEnd: string
): boolean {
  return leftStart <= rightEnd && rightStart <= leftEnd;
}

export function addDays(date: string, days: number): string {
  const parsed = parseDateOnly(date);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

export function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}
