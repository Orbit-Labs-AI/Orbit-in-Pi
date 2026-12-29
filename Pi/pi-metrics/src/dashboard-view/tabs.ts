import { clean } from "../format.ts";
import { cellWidth, shorten } from "../kit/layout/cells.ts";
import { fields } from "../kit/layout/columns.ts";
import { Line } from "../kit/layout/line.ts";
import type { Look } from "../kit/layout/look.ts";
import { pack } from "../kit/layout/pack.ts";
import { Reader } from "../kit/layout/reader.ts";
import type { DashboardSnapshot } from "../protocol/snapshot.ts";
import type { Mark } from "./colors.ts";
import type { Tab } from "./contract.ts";
import { modelNames } from "./model.ts";

/** Where all text begins; the signs of rows stand in the cells before it. */
const LEFT = 2;

const STATUS: Readonly<Record<DashboardSnapshot["session"]["status"], Mark>> = {
  working: ["accent", "●"],
  idle: ["muted", "○"],
  error: ["warning", "✕"],
};

function statusSign(snap: DashboardSnapshot | null, look: Look): string {
  const [color, sign] = STATUS[snap?.session.status ?? "idle"];
  return look.fg(color, sign);
}

function sessionName({ sessionName: name, cwd }: DashboardSnapshot["session"]): string {
  return clean(name ?? cwd.split("/").filter(Boolean).at(-1) ?? cwd) || "Pi Metrics";
}

/** The session, with its model and branch where they fit whole. The Overview has all of it. */
export function sessionRow(snap: DashboardSnapshot | null, width: number, look: Look): Line {
  const name = shorten(snap ? sessionName(snap.session) : "Pi Metrics", width - LEFT - 1);
  const line = new Line(`${statusSign(snap, look)} ${look.fg("text", look.bold(name))}`);
  const add = (wordings: readonly string[]): void => {
    const fits = wordings.find((words) => words && line.width + 3 + cellWidth(words) < width);
    if (fits) line.add(`   ${look.fg("muted", fits)}`);
  };
  add(modelNames(snap?.model));
  if (snap?.session.gitBranch) add([`⎇ ${clean(snap.session.gitBranch)}`]);
  return line;
}

interface TabBar {
  readonly tabs: readonly Tab[];
  readonly active: Tab;
  readonly snapshot: DashboardSnapshot | null;
  /** The session has no row of its own, so that its sign stands here. */
  readonly signed: boolean;
  select(tab: Tab): void;
  more(): void;
}

/** The tabs in as few rows as they need. Where not all fit, those far from the open one are behind "More". */
export function tabRows(bar: TabBar, width: number, rows: number, look: Look): Line[] {
  const { tabs, active, snapshot, signed, select, more } = bar;
  const items = tabs.map((tab, at) => {
    const text = `${at + 1} ${tab.label}${(snapshot && tab.badge?.(snapshot)) || ""}`;
    const far = Math.abs(at - tabs.indexOf(active));
    return { tab, text, ...(far ? { rank: far } : {}) };
  });
  const moreText = (count: number): string => `More ${count}`;
  const packed = (padding: 0 | 1) =>
    pack(items, width - LEFT + padding, {
      width: ({ text }) => cellWidth(text) + 2 * padding,
      more: (count) => cellWidth(moreText(count)) + 2 * padding,
      gap: padding ? 0 : 1,
      rows,
    });
  const roomy = packed(1);
  const padding = roomy.hidden.length ? 0 : 1;
  const { rows: shown, hidden } = padding ? roomy : packed(0);
  const lines = shown.map((row, nth) => {
    const line = new Line(signed && !nth ? statusSign(snapshot, look) : " ");
    for (const { tab, text } of row) {
      const words = padding ? ` ${text} ` : text;
      const drawn =
        tab === active ? look.bg("selectedBg", look.fg("accent", look.bold(words))) : look.fg("muted", words);
      line.add(padding ? "" : " ").add(drawn, () => select(tab));
    }
    return line;
  });
  if (hidden.length)
    lines
      .at(-1)
      ?.add(" ")
      .add(look.fg("accent", moreText(hidden.length)), more);
  return lines;
}

const KEYS = [
  ["1–{tabs}, Tab", "another tab"],
  ["↑ ↓, j k", "move the selection, or the text that is open"],
  ["← →, h l", "fold and unfold; another step in the Trajectory"],
  ["PgUp, PgDn", "a page at a time"],
  ["Home, End", "the first and the latest"],
  ["Enter", "open what is selected"],
  ["Esc", "back"],
  ["q, Ctrl+C", "close the dashboard"],
  ["r, t", "read everything anew; light or dark"],
] as const;
const SPECIAL = [
  ["a", "Overview: all agents together, or the main session alone"],
  ["Space", "Agents and Context: fold and unfold"],
  ["f, /", "Inspector: another filter, and search"],
  ["x, w", "Inspector: unfold thinking and tools, and wrap long lines"],
  ["e", "Trajectory: its events"],
  ["[ ]", "Codemode: another script"],
  ["+ −", "Codemode: zoom into the calls"],
  [
    "Click or tap",
    "tabs, rows, filters, steps, sections, and the keys at the bottom; what has no room there is behind More",
  ],
] as const;

export function helpView(tabs: number): Reader {
  const table = (title: string, keys: readonly (readonly [string, string])[]) => (width: number, look: Look) => [
    look.fg("text", look.bold(title)),
    ...fields(
      keys.map(([key, does]) => [key.replace("{tabs}", String(tabs)), does] as const),
      width,
      look,
    ),
    "",
  ];
  const body = [table("Everywhere", KEYS), table("In one tab", SPECIAL)];
  return new Reader(() => ({ title: "Help", body }));
}
