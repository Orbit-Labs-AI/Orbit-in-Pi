import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { openAddress, openWithSystem } from "../files/open.ts";
import type { Level } from "../kit/command/hub.ts";
import { formatKey } from "../kit/keys.ts";
import { plainLine } from "../kit/text.ts";
import type { Settings, ShortcutKey } from "../settings.ts";
import { Surface } from "./surface.ts";

/** One session of Pi, as every part of the plugin sees it. After its end nothing is drawn, said, sent or opened any more. */
export class SessionScope {
  readonly ctx: ExtensionContext;
  readonly settings: Settings;
  readonly surface: Surface;
  readonly agentDir: string;
  readonly #pi: ExtensionAPI;
  readonly #ended = new AbortController();
  readonly exec: ExtensionAPI["exec"] = (program, args, options) => this.#pi.exec(program, args, options);

  constructor(pi: ExtensionAPI, ctx: ExtensionContext, settings: Settings, agentDir: string) {
    this.#pi = pi;
    this.ctx = ctx;
    this.settings = settings;
    this.agentDir = agentDir;
    this.surface = new Surface(settings, ctx, agentDir);
  }

  /** Aborts with the session. */
  get signal(): AbortSignal {
    return this.#ended.signal;
  }

  get live(): boolean {
    return !this.signal.aborted;
  }

  /** The master switch, in a session that still runs. */
  get enabled(): boolean {
    return this.live && this.settings.get("general.enabled");
  }

  get browser(): string | undefined {
    return this.settings.get("render.browser") || undefined;
  }

  /** A shortcut as the user reads it; empty where there is none, or none that this terminal can send. */
  shortcut(name: ShortcutKey): string {
    const key = this.settings.get(name);
    return key && this.surface.sends(key) ? formatKey(key) : "";
  }

  end(): void {
    this.#ended.abort();
  }

  /** Pi may have replaced the session a moment ago, and then its context throws. */
  notify(message: string, level: Level = "info"): void {
    if (!this.live) return;
    try {
      this.ctx.ui.notify(message, level);
    } catch {
      this.end();
    }
  }

  /** For what is found out while Pi draws: a notice then would draw inside the drawing. */
  notifySoon(message: string, level?: Level): void {
    queueMicrotask(() => this.notify(message, level));
  }

  /** Keeps something in the session, at the place it has come to. The model never sees it. */
  note(kind: string, data: unknown): void {
    if (this.live) this.#pi.appendEntry(kind, data);
  }

  /** A message as if the user had typed it. Pi decides whether it starts a run or joins the one that is under way. */
  send(message: string): void {
    if (this.live) this.#pi.sendUserMessage(message, { deliverAs: "steer" });
  }

  /** Opens a document or folder outside Pi. A refusal (a program, a path off this machine) is said, not silent. */
  async openOutside(path: string): Promise<boolean> {
    if (!this.live) return false;
    const opened = await openWithSystem(this.exec, path);
    if (!opened)
      this.notify(`${plainLine(path)} was not opened: only local documents and folders open from here.`, "warning");
    return opened;
  }

  async openAddress(address: string): Promise<boolean> {
    return this.live && openAddress(this.exec, address);
  }

  copy(text: string): Promise<void> {
    return copyToClipboard(text);
  }

  requestRender(): void {
    if (this.live) this.surface.screen?.requestRender();
  }
}
