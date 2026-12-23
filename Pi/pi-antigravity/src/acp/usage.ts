import { asNonNegInt, plainObject } from "../values.ts";
import type { TurnOutcome } from "./turn-types.ts";
import type { AcpPromptUsage } from "./types.ts";

const REQUIRED = ["inputTokens", "outputTokens", "totalTokens"] as const;
const OPTIONAL = ["cachedReadTokens", "cachedWriteTokens", "thoughtTokens"] as const;

export function parseAcpPromptUsage(raw: unknown): AcpPromptUsage | undefined {
  const record = plainObject(raw);
  const counts = [...REQUIRED, ...OPTIONAL].flatMap((name) => {
    const count = asNonNegInt(record?.[name]);
    return count === undefined ? [] : [[name, count] as const];
  });
  const usage: Partial<AcpPromptUsage> = Object.fromEntries(counts);
  return REQUIRED.every((name) => usage[name] !== undefined) ? (usage as AcpPromptUsage) : undefined;
}

/** A turn that was steered is several prompts, and used what all of them used. */
export function addAcpPromptUsage(a: AcpPromptUsage | undefined, b: AcpPromptUsage): AcpPromptUsage {
  if (!a) return { ...b };
  const names = [...REQUIRED, ...OPTIONAL].filter((name) => a[name] !== undefined || b[name] !== undefined);
  return Object.fromEntries(names.map((name) => [name, (a[name] ?? 0) + (b[name] ?? 0)])) as unknown as AcpPromptUsage;
}

type Ending = Pick<TurnOutcome, "status" | "error">;

const ENDINGS: Readonly<Record<string, Ending>> = {
  end_turn: { status: "ok" },
  max_tokens: { status: "ok" },
  cancelled: { status: "aborted" },
  refusal: { status: "error", error: "ACP: the model refused the request" },
  max_turn_requests: { status: "error", error: "ACP: turn exceeded the request limit" },
  malformed: { status: "error", error: "ACP: the prompt ended without a valid result" },
};

/** How a turn ended. A reason nobody here knows may mean a reply cut short, so it is an error that names it. */
export function endingOf(stopReason: string): Ending {
  const unknown = `ACP: the turn ended with an unknown stop reason (${stopReason.slice(0, 64)})`;
  return Object.hasOwn(ENDINGS, stopReason) ? (ENDINGS[stopReason] as Ending) : { status: "error", error: unknown };
}
