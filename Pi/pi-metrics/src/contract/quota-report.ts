import { isAmount } from "../numbers.ts";
import { listOf, matching, oneOf, orNull, Shape, type Check } from "./shape.ts";

/** The channel an account's quota is reported on, and the type of the entries that keep the reports. */
export const QUOTA_EVENT = "orbit.pi-metrics.quota.v1";

export interface QuotaBucket {
  id: string;
  window: string | null;
  remainingFraction: number | null;
  resetAt: string | null;
}

export interface QuotaGroup {
  name: string;
  models?: string[];
  buckets: QuotaBucket[];
}

export interface QuotaReport {
  version: 1;
  source: string;
  sessionId: string;
  provider: string;
  observedAt: string;
  groups: QuotaGroup[];
}

const isId = matching(/^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]{0,127}$/u);
const isTime: Check = (value) => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));

const BUCKET = new Shape<QuotaBucket>({
  required: {
    id: isId,
    window: orNull(isId),
    remainingFraction: orNull((value) => isAmount(value) && value <= 1),
    resetAt: orNull(isTime),
  },
});
const GROUP = new Shape<QuotaGroup>({
  required: {
    name: matching(/^[\p{L}\p{N}][\p{L}\p{N} ._:/@+()&,-]{0,63}$/u),
    buckets: listOf((value) => BUCKET.matches(value), 16),
  },
  optional: { models: listOf(isId, 64) },
});
const REPORT = new Shape<QuotaReport>({
  required: {
    version: oneOf([1]),
    source: isId,
    sessionId: isId,
    provider: isId,
    observedAt: isTime,
    groups: listOf((value) => GROUP.matches(value), 16),
  },
});

export function readQuotaReport(raw: unknown): QuotaReport | undefined {
  const report = REPORT.read(raw);
  return report && { ...report, groups: structuredClone(report.groups) };
}
