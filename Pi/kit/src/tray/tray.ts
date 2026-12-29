import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { lazy } from "../lazy.ts";
import { errorMessage, plainLine } from "../text.ts";
import { registry, type TraySource } from "./registry.ts";

const viewModule = lazy(() => import("./view.ts"), "tui");
const WIDGET = "orbit.tray.v1";

/** One plugin's share of the row. Only data and actions cross the package boundary, not renderers. */
export class Tray {
  readonly #name: string;
  #ctx: ExtensionContext | undefined;
  #mine: TraySource | undefined;

  constructor(name: string, ctx: ExtensionContext) {
    this.#name = name;
    if (ctx.mode === "tui") this.#ctx = ctx;
  }

  show(source: TraySource): void {
    if (!this.#ctx) return;
    try {
      if (!source.items.length) return this.#remove();
      const { sources, redraw } = registry();
      const items = source.items.map((item) => ({
        ...item,
        key: `${this.#name}:${item.key}`,
        glyph: plainLine(item.glyph),
        label: plainLine(item.label).replace(/\s+/g, " ").trim(),
        open: () => this.#run(() => item.open()),
      }));
      this.#mine = { rank: source.rank, items, list: () => this.#run(() => source.list()) };
      sources.set(this.#name, this.#mine);
      if (redraw) redraw();
      else void this.#run(() => this.#mount());
    } catch (error) {
      this.#remove();
      this.#warn(error);
    }
  }

  dispose(): void {
    this.#remove();
    this.#ctx = undefined;
  }

  #remove(): void {
    if (!this.#mine) return;
    const { sources, redraw } = registry();
    if (sources.get(this.#name) === this.#mine) {
      sources.delete(this.#name);
      if (sources.size) redraw?.();
      else if (redraw) this.#ctx?.ui.setWidget(WIDGET, undefined);
    }
    this.#mine = undefined;
  }

  async #mount(): Promise<void> {
    const { TrayView } = await viewModule();
    const state = registry();
    if (!this.#ctx || !this.#mine || state.redraw || state.sources.get(this.#name) !== this.#mine) return;
    const { ui } = this.#ctx;
    ui.setWidget(WIDGET, (tui, theme) => new TrayView(tui, theme, ui), { placement: "belowEditor" });
  }

  async #run(act: () => void | Promise<void>): Promise<void> {
    if (!this.#ctx) return;
    try {
      await act();
    } catch (error) {
      this.#warn(error);
    }
  }

  #warn(error: unknown): void {
    this.#ctx?.ui.notify(plainLine(`${this.#name}: ${errorMessage(error)}`), "warning");
  }
}
