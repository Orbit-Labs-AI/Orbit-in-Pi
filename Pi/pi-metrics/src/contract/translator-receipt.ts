import type { Usage } from "@earendil-works/pi-ai";
import { isCount, isMeasure } from "../numbers.ts";
import { isBoolean, oneOf, Shape, type Check } from "./shape.ts";

/** The entries the Translator writes, one for each attempt; Pi Metrics only reads them. */
export const TRANSLATOR_USAGE_ENTRY = "orbit.translator.usage.v1";

export interface TranslatorReceipt {
  version: 1;
  requestId: string;
  provider: string;
  model: string;
  /** Null when the provider reported none, which does not make the attempt free. */
  usage: Usage | null;
  status: string;
  direction: "input" | "output" | "subagent";
  nativeAccounting: false;
}

const isLabel: Check = (value) =>
  typeof value === "string" &&
  Boolean(value.trim()) &&
  value.length <= 256 &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);

const COST = new Shape<Usage["cost"]>({
  required: { input: isMeasure, output: isMeasure, cacheRead: isMeasure, cacheWrite: isMeasure, total: isMeasure },
  optional: { totalFromProvider: isBoolean },
});
const USAGE = new Shape<Usage>({
  required: {
    input: isCount,
    output: isCount,
    cacheRead: isCount,
    cacheWrite: isCount,
    totalTokens: isCount,
    cost: (value) => COST.matches(value),
  },
  optional: { reasoning: isCount, cacheWrite1h: isCount, imageOutput: isCount },
});
const RECEIPT = new Shape<TranslatorReceipt>({
  required: {
    version: oneOf([1]),
    requestId: isLabel,
    provider: isLabel,
    model: isLabel,
    usage: (value) => value === null || USAGE.matches(value),
    status: isLabel,
    direction: oneOf(["input", "output", "subagent"]),
    nativeAccounting: oneOf([false]),
  },
});

function partsFit({ reasoning = 0, imageOutput = 0, cacheWrite1h = 0, output, cacheWrite }: Usage): boolean {
  return reasoning <= output && imageOutput <= output && cacheWrite1h <= cacheWrite;
}

export function readReceipt(value: unknown): TranslatorReceipt | undefined {
  const receipt = RECEIPT.read(value);
  const usage = receipt?.usage;
  if (!receipt || (usage && !partsFit(usage))) return undefined;
  return { ...receipt, usage: usage ? { ...USAGE.pick(usage), cost: COST.pick(usage.cost) } : null };
}
