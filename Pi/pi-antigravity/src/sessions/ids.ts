import { trimmedString } from "../values.ts";

const SEPARATOR = "#once-";

/** The id of a Pi session; one without is known by its folder. */
export const sessionIdOr = (id: string | undefined, cwd: string): string => trimmedString(id) ?? `cwd:${cwd}`;

/** A request beside a Pi session, such as a compaction summary, has a key of its own that still names the session. */
export const oneOffKey = (piSessionId: string, number: number): string => `${piSessionId}${SEPARATOR}${number}`;

export function basePiSessionId(key: string): string {
  return key.split(SEPARATOR, 1)[0] ?? key;
}
