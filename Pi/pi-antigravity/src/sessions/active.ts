import type { ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { SessionUi } from "../kit/session-ui.ts";
import { trimmedString } from "../values.ts";
import { sessionIdOr } from "./ids.ts";

export function piSessionIdOf({ sessionManager, cwd }: Pick<ExtensionContext, "cwd" | "sessionManager">): string {
  return sessionIdOr(sessionManager.getSessionId(), cwd);
}

/** Work between sessions still asks for the one Pi has replaced, whose context throws: then there is no session. */
export class ActiveSession extends SessionUi {
  get context(): ExtensionContext | undefined {
    return this.read((ctx) => (ctx.cwd ? ctx : undefined));
  }

  get id(): string | undefined {
    return this.read(piSessionIdOf);
  }

  get ui(): ExtensionUIContext | undefined {
    return this.read((ctx) => (ctx.hasUI ? ctx.ui : undefined));
  }

  get leaf(): string | undefined {
    return this.read((ctx) => trimmedString(ctx.sessionManager.getLeafId()));
  }

  is(piSessionId: string): boolean {
    return this.id === piSessionId;
  }
}
