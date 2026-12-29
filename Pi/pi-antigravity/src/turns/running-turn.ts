import type { TurnHandle } from "../acp/turn-types.ts";
import type { AskQuestionItem } from "../acp/types.ts";
import type { BilledTokens } from "../sessions/binding.ts";
import { NO_TOKENS } from "./billing.ts";
import { NativeTools } from "./native-tools.ts";
import type { TurnSession } from "./session.ts";

/** A turn of AGY's from its start to its end. It fills a reply of Pi, and one more after each call of Pi's tools. */
export class RunningTurn {
  readonly handle: TurnHandle;
  readonly session: TurnSession;
  readonly sessionOnly: boolean;
  readonly tools = new NativeTools();
  readonly questions: AskQuestionItem[] = [];
  /** What the replies of the turn were billed so far. */
  billed: BilledTokens = NO_TOKENS;
  occupancy = 0;
  /** Whether AGY has stored what Pi handed over last. */
  hasArrived: () => boolean;

  constructor(handle: TurnHandle, session: TurnSession, hasArrived: () => boolean, sessionOnly = false) {
    this.sessionOnly = sessionOnly;
    this.handle = handle;
    this.session = session;
    this.hasArrived = hasArrived;
  }
}
