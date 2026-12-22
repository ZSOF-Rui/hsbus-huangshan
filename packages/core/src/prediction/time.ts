/** 中国本地时间/日期类型/半小时时段。所有聚合都按 Asia/Shanghai，不依赖机器时区。 */
import type { DayType } from "./types.ts";

export interface LocalTimeParts {
  date: string;
  /** 0=周日 … 6=周六 */
  weekday: number;
  minutes: number;
  bucket: number;
}

const FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function localTimeParts(value: number | string | Date): LocalTimeParts {
  const date = value instanceof Date ? value : new Date(value);
  const parts = FORMATTER.formatToParts(date);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const year = pick("year");
  const month = pick("month");
  const day = pick("day");
  const hour = pick("hour") % 24;
  const minute = pick("minute");
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const minutes = hour * 60 + minute;
  return {
    date: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    weekday,
    minutes,
    bucket: Math.min(47, Math.floor(minutes / 30)),
  };
}

export function localDateOf(value: number | string | Date): string {
  return localTimeParts(value).date;
}

export function dayTypeOf(
  value: number | string | Date,
  overrides: Readonly<Record<string, DayType>> = {},
): DayType {
  const parts = localTimeParts(value);
  const override = overrides[parts.date];
  if (override === "weekday" || override === "weekend" || override === "holiday") return override;
  return parts.weekday === 0 || parts.weekday === 6 ? "weekend" : "weekday";
}

export function bucketLabel(bucket: number): string {
  const start = Math.max(0, Math.min(47, Math.trunc(bucket))) * 30;
  const hh = String(Math.floor(start / 60)).padStart(2, "0");
  const mm = String(start % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}
