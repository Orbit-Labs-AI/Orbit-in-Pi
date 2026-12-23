/** `strict` is a carrier with nothing but Pi's tools, `orchestration` plain `agy acp` with all AGY brings. */
export type AcpProfile = "strict" | "orchestration";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AgyEffort = (typeof EFFORTS)[number];

export function isEffort(value: unknown): value is AgyEffort {
  return EFFORTS.some((effort) => effort === value);
}
