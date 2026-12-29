import { SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import type { Settings } from "../settings.ts";
import { placeholderSupport } from "../terminal/kitty.ts";
import { terminalReport, usableProtocol, type TerminalReport } from "../terminal/terminal.ts";
import { onScreen, type DrawnScreen } from "./selected-rows.ts";

type ScreenMode = "fullscreen" | "regular";
interface Graphics {
  protocol: TerminalReport["protocol"];
  placeholders: boolean;
}
/** Ctrl or Alt with a letter has reached programs since the first terminals, Ctrl+Shift has not. */
const CLASSIC = /^(?:ctrl|alt|ctrl\+alt)\+[a-z]$/;

/** What there is to draw on: Pi's screen, what the terminal can do, and what Pi's own settings allow. */
export class Surface {
  readonly #settings: Settings;
  readonly #pi: Pick<ExtensionAPI, "getSettings">;
  /** Pi's settings as they were last read from the running Pi: its files say nothing of a flag or a trusted project. */
  #native: SettingsManager;
  #drawing?: { graphics?: Graphics };
  screen: tui.TUI | undefined;
  /** The columns that a panel beside the chat takes: whoever puts one there says so before Pi lays the chat out again. */
  docked = 0;

  constructor(settings: Settings, pi: Pick<ExtensionAPI, "getSettings">) {
    this.#settings = settings;
    this.#pi = pi;
    this.#native = SettingsManager.inMemory(pi.getSettings());
  }

  get mode(): ScreenMode | undefined {
    if (this.screen instanceof tui.TuiAltScreen) return "fullscreen";
    return this.screen instanceof tui.TuiMainScreen ? "regular" : undefined;
  }

  get fullscreen(): boolean {
    return this.mode === "fullscreen";
  }

  /** The columns that are there for the chat. A panel needs fullscreen mode, and is gone as soon as Pi leaves it. */
  get columns(): number {
    const columns = this.screen?.terminal?.columns ?? 80;
    return this.docked && this.fullscreen ? columns - this.docked : columns;
  }

  /** The rows of the screen. */
  get height(): number {
    return this.screen?.terminal?.rows ?? 40;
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

  /** Formulas and diagrams share one answer for this drawing. The switches for showing images stay live. */
  drawing(active: boolean): void {
    this.#drawing = active ? {} : undefined;
  }

  get #graphics(): Graphics {
    if (this.#drawing?.graphics) return this.#drawing.graphics;
    const wanted = this.#settings.get("render.placeholders");
    const protocol = this.protocol;
    const placeholders =
      wanted === "auto" ? placeholderSupport(process.env, protocol) : wanted === "on" && protocol === "kitty";
    const graphics = { protocol, placeholders };
    if (this.#drawing) this.#drawing.graphics = graphics;
    return graphics;
  }

  get placeholders(): boolean {
    return this.#graphics.placeholders;
  }

  get mathImages(): boolean {
    return this.#settings.get("render.math") === "auto" && this.showImages && Boolean(this.#graphics.protocol);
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

  /** Reads Pi's settings again; says whether they change what is drawn. */
  refresh(): boolean {
    const state = () => `${this.#native.getShowImages()} ${this.#native.getMermaidRenderingMode()}`;
    const before = state();
    this.#native = SettingsManager.inMemory(this.#pi.getSettings());
    return state() !== before;
  }
}
