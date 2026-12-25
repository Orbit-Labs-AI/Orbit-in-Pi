import { SettingsManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import type { Settings } from "../settings.ts";
import { placeholderSupport } from "../terminal/kitty.ts";
import { terminalReport, usableProtocol, type TerminalReport } from "../terminal/terminal.ts";
import { onScreen, type DrawnScreen } from "./selected-rows.ts";

type ScreenMode = "fullscreen" | "regular";
/** Ctrl or Alt with a letter has reached programs since the first terminals, Ctrl+Shift has not. */
const CLASSIC = /^(?:ctrl|alt|ctrl\+alt)\+[a-z]$/;

/** What there is to draw on: Pi's screen, what the terminal can do, and what Pi's own settings allow. */
export class Surface {
  readonly #settings: Settings;
  readonly #native: SettingsManager;
  screen: tui.TUI | undefined;

  constructor(settings: Settings, ctx: ExtensionContext, agentDir: string) {
    this.#settings = settings;
    this.#native = SettingsManager.create(ctx.cwd, agentDir, { projectTrusted: ctx.isProjectTrusted() });
  }

  get mode(): ScreenMode | undefined {
    if (this.screen instanceof tui.TuiAltScreen) return "fullscreen";
    return this.screen instanceof tui.TuiMainScreen ? "regular" : undefined;
  }

  get fullscreen(): boolean {
    return this.mode === "fullscreen";
  }

  visible(component: object): boolean {
    return !!this.screen && onScreen(this.screen as DrawnScreen, component);
  }

  get showImages(): boolean {
    return this.#native.getShowImages();
  }

  /** Whether the terminal can send this shortcut: Apple's sends Ctrl+V for Ctrl+Shift+V. */
  sends(key: string): boolean {
    return CLASSIC.test(key) || process.env.TERM_PROGRAM !== "Apple_Terminal";
  }

  get protocol() {
    const raw = tui.getCapabilities().images;
    return usableProtocol(raw, this.fullscreen) ? raw : null;
  }

  get placeholders(): boolean {
    const wanted = this.#settings.get("render.placeholders");
    const protocol = this.protocol;
    if (wanted === "auto") return placeholderSupport(process.env, protocol);
    return wanted === "on" && protocol === "kitty";
  }

  get mathImages(): boolean {
    return this.#settings.get("render.math") === "auto" && this.showImages && Boolean(this.protocol);
  }

  /** Pages and documents can be drawn: only Kitty's placeholder cells can stand beside the chat. */
  get showsPages(): boolean {
    return this.showImages && this.placeholders;
  }

  /** What is on screen in fullscreen mode; in regular mode the terminal scrolls back on its own. */
  get rows(): readonly string[] | undefined {
    return this.screen instanceof tui.TuiAltScreen ? this.screen.getScreenLines() : undefined;
  }

  diagrams(streaming?: boolean): boolean {
    const wanted = this.#settings.get("render.diagrams");
    const native = this.#native.getMermaidRenderingMode();
    if (wanted === "off" || (wanted === "auto" && native === "off")) return false;
    return !streaming || native === "streaming";
  }

  report(showImages: boolean, mode: string | undefined = this.mode ?? this.#native.getTuiMode()): TerminalReport {
    return terminalReport({
      protocol: tui.getCapabilities().images,
      placeholders: this.placeholders,
      cell: tui.getCellDimensions(),
      showImages,
      fullscreen: mode === "fullscreen",
    });
  }

  /** Reads Pi's settings again; says whether they change what is drawn. Untrusted projects have no say in it. */
  async refresh(ctx: ExtensionContext): Promise<boolean> {
    const state = () => `${this.#native.getShowImages()} ${this.#native.getMermaidRenderingMode()}`;
    const before = state();
    this.#native.setProjectTrusted(ctx.isProjectTrusted());
    await this.#native.reload();
    return state() !== before;
  }
}
