import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Level } from "./command/hub.ts";
import { plainText } from "./text.ts";

/**
 * What a package tells the user outside a command. Work that outlives a session, such as a check that waits for npm,
 * still holds its context, which throws once Pi replaced it: then there is nobody to tell.
 */
export class SessionUi {
  #ctx: ExtensionContext | undefined;

  attach(ctx: ExtensionContext): void {
    this.#ctx = ctx;
  }

  detach(): void {
    this.#ctx = undefined;
  }

  notify(message: string, level: Level = "info"): void {
    this.read((ctx) => {
      if (ctx.hasUI) ctx.ui.notify(plainText(message), level);
    });
  }

  status(key: string, text: string | undefined): void {
    this.read((ctx) => {
      if (ctx.hasUI) ctx.ui.setStatus(key, text);
    });
  }

  read<T>(look: (ctx: ExtensionContext) => T): T | undefined {
    try {
      return this.#ctx && look(this.#ctx);
    } catch {
      this.detach();
      return undefined;
    }
  }
}
