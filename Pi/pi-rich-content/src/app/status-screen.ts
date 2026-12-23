import type { ExtensionUIContext, KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import {
  matchesKey,
  ScrollView,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";
import { IDENTITY } from "../identity.ts";
import { plainLine } from "../kit/text.ts";
import type { Section, StatusReport } from "./status-report.ts";

const LABEL_COLUMNS = 14;
const MAX_ROWS = 30;
/** Below this the box has no frame. */
const FRAMED = { columns: 20, rows: 7 };
/** Below this the values stand behind their labels instead of in a column. */
const WIDE_COLUMNS = 50;

function sectionRows(sections: readonly Section[], theme: Theme, width: number): string[] {
  return sections.flatMap(({ title, rows }, index) => [
    ...(index ? [""] : []),
    ...wrapTextWithAnsi(theme.fg("accent", theme.bold(title)), width),
    ...rows.flatMap(({ label, value, tone = "text" }) => {
      const name = theme.fg("muted", label);
      // Environment names and errors are data, never escape sequences for the terminal.
      const said = theme.fg(tone, plainLine(value).slice(0, 2048));
      if (width < WIDE_COLUMNS) return wrapTextWithAnsi(`${name}: ${said}`, width);
      const indent = " ".repeat(LABEL_COLUMNS);
      return wrapTextWithAnsi(said, width - LABEL_COLUMNS).map(
        (line, row) => (row ? indent : name + " ".repeat(LABEL_COLUMNS - visibleWidth(label))) + line,
      );
    }),
  ]);
}

interface StatusScreenOptions {
  readonly host: TUI;
  readonly keybindings: KeybindingsManager;
  theme(): Theme;
  read(): StatusReport;
  done(): void;
}

/** The status over the chat: a summary, and behind `d` everything worth knowing when something is wrong. */
export class StatusScreen implements Component {
  readonly #options: StatusScreenOptions;
  readonly #body: ScrollView;
  #details = false;
  #closed = false;

  constructor(options: StatusScreenOptions) {
    this.#options = options;
    this.#body = new ScrollView(
      {
        invalidate() {},
        render: (width) => {
          const report = options.read();
          return sectionRows(this.#details ? report.details : report.summary, options.theme(), width);
        },
      },
      { follow: "none", scrollbar: "hidden" },
    );
  }

  render(width: number): string[] {
    if (width < 1) return [];
    const theme = this.#options.theme();
    const height = Math.max(1, Math.min(MAX_ROWS, this.#options.host.terminal.rows));
    const framed = width >= FRAMED.columns && height >= FRAMED.rows;
    const inner = Math.max(1, width - (framed ? 4 : 0));
    const rows = Math.max(1, height - (framed ? 4 : Number(height >= 4) + Number(height >= 2)));
    const content = this.#body.render(inner);
    this.#body.updateLayout(content.length, rows, () => this.#draw());
    const body = content.slice(this.#body.scrollTop, this.#body.scrollTop + rows);
    const title = `${IDENTITY.product} · ${this.#details ? "Diagnostics" : "Status"}`;
    const footer = theme.fg("muted", this.#help(inner, content.length));
    const heading = height >= 4 ? [theme.fg("accent", theme.bold(title))] : [];
    const lines = framed
      ? this.#frame(theme, width, { title, body, footer })
      : [...heading, ...body, ...(height >= 2 ? [footer] : [])];
    return lines.map((line) => theme.bg("toolPendingBg", truncateToWidth(line, width, "…", true)));
  }

  invalidate(): void {
    this.#body.invalidate();
  }

  handleInput(data: string): void {
    if (this.#closed) return;
    const { keybindings } = this.#options;
    const view = this.#body;
    const page = Math.max(1, view.viewportHeight - 1);
    const is = (action: Parameters<KeybindingsManager["matches"]>[1]): boolean => keybindings.matches(data, action);
    if (is("tui.select.cancel") || is("tui.select.confirm") || matchesKey(data, "q")) {
      this.#closed = true;
      this.#options.done();
    } else if (matchesKey(data, "d")) {
      this.#details = !this.#details;
      view.scrollToStart();
      this.#draw();
    } else if (is("tui.select.up")) view.scrollBy(-1);
    else if (is("tui.select.down")) view.scrollBy(1);
    else if (is("tui.select.pageUp")) view.scrollBy(-page);
    else if (is("tui.select.pageDown")) view.scrollBy(page);
    else if (matchesKey(data, "home")) view.scrollToStart();
    else if (matchesKey(data, "end")) view.scrollToEnd();
  }

  dispose(): void {
    this.#closed = true;
  }

  #draw(): void {
    if (!this.#closed) this.#options.host.requestRender();
  }

  /** The longest help that fits. */
  #help(width: number, total: number): string {
    const { scrollTop, viewportHeight } = this.#body;
    const range = `${scrollTop + 1}-${Math.min(total, scrollTop + viewportHeight)}/${total}`;
    const key = (action: Parameters<KeybindingsManager["getKeys"]>[0], fallback: string) => {
      const name = this.#options.keybindings.getKeys(action)[0] ?? fallback;
      return name === "escape" ? "Esc" : name === "up" ? "↑" : name === "down" ? "↓" : plainLine(name);
    };
    const close = key("tui.select.cancel", "q");
    const arrows = `${key("tui.select.up", "up")}/${key("tui.select.down", "down")}`;
    const scroll = total > viewportHeight ? ` · ${arrows} scroll · ${range}` : "";
    const other = this.#details ? "summary" : "diagnostics";
    const helps = [`${close} close · d ${other}${scroll}`, `q close · d${scroll}`, "q close · d", "q/d"];
    return helps.find((text) => visibleWidth(text) <= width) ?? "q";
  }

  #frame(theme: Theme, width: number, parts: { title: string; body: readonly string[]; footer: string }): string[] {
    const border = (line: string): string => theme.fg("border", line);
    const row = (line: string): string =>
      `${border("│")} ${truncateToWidth(line, width - 4, "…", true)} ${border("│")}`;
    const rule = "─".repeat(width - 2);
    const heading = truncateToWidth(` ${parts.title} `, width - 2, "…");
    const rest = "─".repeat(Math.max(0, width - 2 - visibleWidth(heading)));
    return [
      `${border("╭")}${theme.fg("accent", theme.bold(heading))}${border(`${rest}╮`)}`,
      ...parts.body.map(row),
      border(`├${rule}┤`),
      row(parts.footer),
      border(`╰${rule}╯`),
    ];
  }
}

export async function showStatus(ui: ExtensionUIContext, read: (mode: string) => StatusReport): Promise<void> {
  await ui.custom<void>(
    (host, _theme, keybindings, done) =>
      new StatusScreen({
        host,
        keybindings,
        theme: () => ui.theme,
        read: () => read(host.mode),
        done: () => done(undefined),
      }),
    { overlay: true, overlayOptions: { anchor: "center", width: 86, maxHeight: "100%" } },
  );
}
