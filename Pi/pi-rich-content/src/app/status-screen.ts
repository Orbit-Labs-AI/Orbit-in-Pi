import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import type { KeybindingsManager, TUI } from "@earendil-works/pi-tui";
import { IDENTITY } from "../identity.ts";
import { cellWidth, wrapLine } from "../kit/layout/cells.ts";
import { fields } from "../kit/layout/columns.ts";
import type { Panel } from "../kit/layout/panel.ts";
import { Reader } from "../kit/layout/reader.ts";
import { showPanel } from "../kit/layout/show.ts";
import { TITLE_FRAME, type Action } from "../kit/layout/view.ts";
import type { Section, StatusReport } from "./status-report.ts";

interface StatusScreenOptions {
  readonly host: TUI;
  readonly keybindings: KeybindingsManager;
  theme(): Theme;
  read(): StatusReport;
}

function sectionRows(sections: readonly Section[], theme: Theme, width: number): string[] {
  return sections.flatMap(({ title, rows }, index) => [
    ...(index ? [""] : []),
    ...wrapLine(title, width).map((line) => theme.fg("accent", theme.bold(line))),
    ...fields(
      rows.map(({ label, value, tone = "text" }) => [label, value, (line) => theme.fg(tone, line)]),
      width,
      theme,
    ),
  ]);
}

/** The kit shows the keys that always work. Say which ones the user bound as well. */
function customKeys(keys: KeybindingsManager): string[] {
  const [close = "escape"] = keys.getKeys("tui.select.cancel");
  const [up = "up"] = keys.getKeys("tui.select.up");
  const [down = "down"] = keys.getKeys("tui.select.down");
  const help = [
    close !== "escape" && `${close} close`,
    (up !== "up" || down !== "down") && `${up}/${down} scroll`,
  ].filter(Boolean);
  return help.length ? [help.join(" · ")] : [];
}

class Report extends Reader {
  readonly #panel: Panel;

  constructor(panel: Panel, { host, keybindings, theme, read }: StatusScreenOptions) {
    let details = false;
    const head = customKeys(keybindings);
    const body = [
      (width: number) => {
        const report = read();
        return sectionRows(details ? report.details : report.summary, theme(), width);
      },
    ];
    const change = () => {
      details = !details;
      this.press("home");
    };
    super(() => {
      const name = details ? "Diagnostics" : "Status";
      const title = `${IDENTITY.product} · ${name}`;
      return {
        title: cellWidth(title) + TITLE_FRAME <= host.terminal.columns ? title : name,
        head,
        body,
        actions: [{ key: "d", label: details ? "summary" : "diagnostics", run: change }],
      };
    });
    this.#panel = panel;
  }

  /** Both pages and the other report must be a tap away, even on a low screen. */
  override get actions(): readonly Action[] {
    return super.actions.map((action) => ({ ...action, rank: 0 }));
  }

  override press(key: string): boolean {
    if (key !== "enter") return super.press(key);
    this.#panel.close();
    return true;
  }
}

export async function showStatus(ui: ExtensionUIContext, read: (mode: string) => StatusReport): Promise<void> {
  await showPanel(
    ui,
    (panel, host, keybindings) =>
      new Report(panel, { host, keybindings, theme: () => ui.theme, read: () => read(host.mode) }),
  );
}
