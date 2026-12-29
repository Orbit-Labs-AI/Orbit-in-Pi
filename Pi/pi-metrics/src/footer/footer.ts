import type {
  ExtensionCommandContext,
  ExtensionContext,
  ReadonlyFooterDataProvider,
} from "@earendil-works/pi-coding-agent";
import type { Component, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { MetricsEngine } from "../engine/engine.ts";
import type { Act, Line } from "../kit/layout/line.ts";
import { layoutFooter } from "./footer-layout.ts";
import { footerState, type HostState } from "./footer-state.ts";

const NOT_OWNED = "Metrics does not own the footer. Use /metrics footer on to enable it first.";

/** Whether the footer of Pi Metrics shows, and folded or open. Another extension can take Pi's footer over. */
export class MetricsFooter {
  readonly #engine: MetricsEngine;
  readonly #context: () => ExtensionContext | undefined;
  readonly #more: Act;
  readonly #fold = () => this.toggle();
  #view: FooterView | undefined;
  #enabled = true;
  #collapsed = false;

  constructor(engine: MetricsEngine, context: () => ExtensionContext | undefined, more: Act) {
    this.#more = more;
    this.#engine = engine;
    this.#context = context;
  }

  get columns(): number | undefined {
    return this.#view?.columns;
  }

  get collapsed(): boolean {
    return this.#collapsed;
  }

  start(ctx: ExtensionContext, enabled: boolean, collapsed: boolean): void {
    this.#collapsed = collapsed;
    this.setEnabled(ctx, enabled);
  }

  /** Shows it, or gives the footer back to Pi. */
  setEnabled(ctx: ExtensionContext, enabled: boolean): void {
    this.#enabled = enabled;
    if (enabled && !this.#view)
      ctx.ui.setFooter((tui, _theme, data) => {
        this.#view = new FooterView(tui, data, this);
        return this.#view;
      });
    if (!enabled && this.#view) ctx.ui.setFooter(undefined);
  }

  repaint(): void {
    this.#view?.repaint();
  }

  /** Folds or opens it; one that another extension replaced stays as it is. */
  toggle(): void {
    if (!this.#enabled || !this.#view) return;
    this.#collapsed = !this.#collapsed;
    this.#view.repaint();
  }

  /** `/metrics footer <action>`. */
  run(action: string, ctx: ExtensionCommandContext): void {
    if (action === "on" || action === "off") this.setEnabled(ctx, action === "on");
    else if (!this.#view) ctx.ui.notify(NOT_OWNED, "info");
    else if (action === "toggle" || this.#collapsed !== (action === "collapse")) this.toggle();
  }

  /** The Git branch and the statuses, which Pi tells only the footer it shows; undefined while that is another one. */
  get host(): HostState | undefined {
    return this.#view?.host;
  }

  draw(host: HostState, columns: number, rows: number): readonly Line[] {
    const ctx = this.#context();
    if (!ctx) return [];
    this.#engine.setGitBranch(host.branch);
    this.#engine.sync(ctx);
    return layoutFooter(footerState(this.#engine, ctx, host), ctx.ui.theme, columns, rows, {
      more: this.#more,
      toggle: this.#fold,
    });
  }

  /** Pi or another extension replaced the view, or the session ended. */
  release(view = this.#view): void {
    if (this.#view === view) this.#view = undefined;
  }
}

/** The component Pi draws. A click on its button folds or opens it. */
class FooterView implements Component {
  readonly #tui: TUI;
  readonly #data: ReadonlyFooterDataProvider;
  readonly #footer: MetricsFooter;
  readonly #unsubscribe: () => void;
  #lines: readonly Line[] = [];
  #columns: number | undefined;
  get columns(): number | undefined {
    return this.#columns;
  }
  #pressed: Act | undefined;

  constructor(tui: TUI, data: ReadonlyFooterDataProvider, footer: MetricsFooter) {
    this.#tui = tui;
    this.#data = data;
    this.#footer = footer;
    this.#unsubscribe = data.onBranchChange(() => this.repaint());
  }

  get host(): HostState {
    return {
      branch: this.#data.getGitBranch(),
      statuses: this.#data.getExtensionStatuses(),
      collapsed: this.#footer.collapsed,
    };
  }

  repaint(): void {
    this.#tui.requestRender();
  }

  invalidate(): void {
    this.#lines = [];
    this.#pressed = undefined;
  }

  dispose(): void {
    this.#unsubscribe();
    this.#footer.release(this);
  }

  render(columns: number): string[] {
    if (this.#columns !== columns) this.#pressed = undefined;
    this.#columns = columns;
    this.#lines = this.#footer.draw(this.host, columns, this.#tui.terminal.rows);
    return this.#lines.map((line) => line.text);
  }

  handleMouse({ type, button, x, y, width, ctrl, alt, shift }: TuiMouseEvent): TuiMouseEventResult | undefined {
    const plain = button === "left" && !ctrl && !alt && !shift;
    const act = plain && this.#tui.mode === "fullscreen" && width === this.#columns ? this.#lines[y]?.at(x) : undefined;
    if (type !== "press" && type !== "click") return undefined;
    const pressed = this.#pressed;
    this.#pressed = type === "press" ? act : undefined;
    if (!act) return undefined;
    if (type === "press") return { handled: true, render: false };
    if (pressed !== act) return undefined;
    act();
    return { handled: true, render: true };
  }
}
