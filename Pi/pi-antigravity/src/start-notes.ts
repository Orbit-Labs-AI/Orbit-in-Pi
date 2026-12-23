import { IDENTITY } from "./identity.ts";
import type { SessionUi } from "./kit/session-ui.ts";

interface StartFacts {
  readonly previous: string | undefined;
  readonly warnings: readonly string[];
}

/** Tells the user what they should know once Pi has loaded this release; most times that is nothing. */
export function announceStart(ui: Pick<SessionUi, "notify">, { previous, warnings }: StartFacts): void {
  const lines = [...warnings];
  if (previous)
    lines.push(`Updated from ${previous}. Run /agy help for the commands and /agy settings for every switch.`);
  if (lines.length)
    ui.notify([`${IDENTITY.product} ${IDENTITY.version}`, ...lines].join("\n"), warnings.length ? "warning" : "info");
}
