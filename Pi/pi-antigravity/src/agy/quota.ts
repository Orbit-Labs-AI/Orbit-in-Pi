import type { JsonRecord } from "../kit/json.ts";
import { asNonEmptyString, asString, finiteNumber, plainObject } from "../values.ts";

export interface AgyQuotaBucket {
  readonly id?: string;
  readonly name: string;
  readonly window: string;
  /** Left out by AGY for a bucket that counts requests or has no data. */
  readonly remainingFraction?: number;
  readonly remainingAmount?: number;
  readonly disabled?: boolean;
  readonly resetTime?: string;
}

export interface AgyQuotaGroup {
  readonly name: string;
  readonly description?: string;
  readonly buckets: readonly AgyQuotaBucket[];
}

export interface AgyQuotaReport {
  readonly groups: readonly AgyQuotaGroup[];
}

function usageData(raw: string): JsonRecord {
  let parsed: JsonRecord | undefined;
  try {
    parsed = plainObject(JSON.parse(raw));
  } catch {
    throw new Error("agy usage response was not valid JSON");
  }
  if (!parsed) throw new Error("agy usage response was not a JSON object");
  const result = parsed.event === undefined ? parsed : plainObject(parsed.result);
  if (!result) throw new Error("agy usage result envelope missing result object");
  const status = (asString(result.status) ?? "").toUpperCase();
  if (status && status !== "SUCCESS" && status !== "OK") throw new Error(`agy usage reported status ${status}`);
  return plainObject(plainObject(result.command)?.data) ?? plainObject(result.data) ?? result;
}

const list = <T>(raw: unknown, read: (item: JsonRecord) => T | undefined): T[] =>
  (Array.isArray(raw) ? raw : []).flatMap((item) => {
    const record = plainObject(item);
    return (record && read(record)) ?? [];
  });

function quotaBucket(raw: JsonRecord): AgyQuotaBucket | undefined {
  const id = asString(raw.id);
  const name = asNonEmptyString(raw.name) ?? id;
  if (!name) return undefined;
  const fraction = [raw.remaining_fraction, raw.remainingFraction, raw.remaining].map(finiteNumber).find(isKnown);
  const amount = [raw.remaining_amount, raw.remainingAmount].map(finiteNumber).find(isKnown);
  const resetTime = asString(raw.reset_time) ?? asString(raw.resetTime);
  return {
    ...(id === undefined ? {} : { id }),
    name,
    window: asString(raw.window) ?? "unknown",
    ...(fraction === undefined ? {} : { remainingFraction: Math.max(0, Math.min(1, fraction)) }),
    ...(amount === undefined ? {} : { remainingAmount: Math.max(0, Math.floor(amount)) }),
    ...(raw.disabled === true ? { disabled: true } : {}),
    ...(resetTime === undefined ? {} : { resetTime }),
  };
}

const isKnown = (value: number | undefined): value is number => value !== undefined;

function quotaGroup(raw: JsonRecord): AgyQuotaGroup | undefined {
  const name = asNonEmptyString(raw.name);
  const description = asString(raw.description);
  return name
    ? { name, ...(description === undefined ? {} : { description }), buckets: list(raw.buckets, quotaBucket) }
    : undefined;
}

/** `agy usage --json`: the quota as AGY's server reports it, with exact fractions. */
export function parseAgyUsageJson(raw: string): AgyQuotaReport {
  const groups = list(usageData(raw).groups, quotaGroup);
  if (!groups.length) throw new Error("no quota groups in agy usage payload");
  return { groups };
}

/** Precise enough to show what one session used: AGY reports about seven digits, and 99.997% is not 100%. */
export function formatQuotaPercent(fraction: number): string {
  const percent = Math.max(0, Math.min(1, fraction)) * 100;
  if (Number.isInteger(percent)) return `${percent}%`;
  const digits = percent >= 99 || percent < 1 ? 3 : 1;
  return `${Number(percent.toFixed(digits))}%`;
}
