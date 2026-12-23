import type { DashboardSnapshot } from "../protocol/snapshot.ts";
import { cellWidth, field, truncateCells } from "./cells.ts";
import type { Hint, Tab } from "./contract.ts";
import { modelNames } from "./model.ts";
import { mark, type Mark, type Palette } from "./palette.ts";
import { Line } from "./rows.ts";
import { group, type Group } from "./sheet.ts";

const STATUS: Readonly<Record<DashboardSnapshot["session"]["status"], Mark>> = {
  working: ["accent", "●"],
  idle: ["muted", "○"],
  error: ["warn", "✕"],
};

function sessionTitle(session: DashboardSnapshot["session"] | undefined): string {
  if (session?.sessionName) return field(session, session.sessionName);
  if (session?.cwd) return field(session, session.cwd.split("/").filter(Boolean).at(-1) ?? session.cwd);
  return "Pi Metrics";
}

interface Scope {
  readonly all: boolean;
  toggle(): void;
}

/** The session, with its model and branch where they fit whole, and at the right whose figures these are. */
export function title(snap: DashboardSnapshot | null, p: Palette, cols: number, scope: Scope | undefined): Line {
  const session = snap?.session;
  const right = scope ? (scope.all ? "all agents" : "main session only") : "";
  const room = Math.max(8, cols - cellWidth(right) - 2);
  let left = truncateCells(
    `${mark(p, STATUS[session?.status ?? "idle"])} ${p.fg(p.bold(sessionTitle(session)))}`,
    room,
  );
  const add = (wordings: readonly string[]): void => {
    const text = wordings.find((words) => cellWidth(left) + 3 + cellWidth(words) <= room);
    if (text) left += `   ${p.muted(text)}`;
  };
  add(modelNames(snap?.model));
  if (session?.gitBranch) add([`⎇ ${field(session, session.gitBranch)}`]);
  const line = new Line().add(left);
  if (!scope) return line;
  return line.add(" ".repeat(Math.max(1, cols - line.columns - cellWidth(right)))).add(p.fg2(right), scope.toggle);
}

/** Ways to write the tabs, from the roomy to the short; on a narrow pane at least the open one has its whole name. */
const FORMS: readonly ((key: number, tab: Tab, badge: string, open: boolean) => string)[] = [
  (key, tab, badge) => ` ${key} ${tab.label}${badge} `,
  (key, tab, badge) => `${key} ${tab.label}${badge}`,
  (key, tab, badge, open) => `${key} ${open ? tab.label : tab.short}${badge}`,
  (key, tab, badge) => `${key} ${tab.short}${badge}`,
];

export function tabBar(
  tabs: readonly Tab[],
  active: Tab,
  snap: DashboardSnapshot | null,
  p: Palette,
  cols: number,
  select: (tab: Tab) => void,
): Line {
  const written = FORMS.map((form) =>
    tabs.map((tab, i) => form(i + 1, tab, (snap && tab.badge?.(snap)) || "", tab === active)),
  );
  const fits = (texts: readonly string[]): boolean =>
    texts.reduce((sum, text) => sum + cellWidth(text) + 1, texts[0]?.startsWith(" ") ? -1 : 0) <= cols;
  const texts = written.find(fits) ?? written.at(-1) ?? [];
  // The text of the first tab begins where the title above it does.
  const line = new Line().add(texts[0]?.startsWith(" ") ? "" : " ");
  for (const [i, tab] of tabs.entries()) {
    const text = texts[i] ?? "";
    if (line.columns + cellWidth(text) > cols) break;
    line.add(tab === active ? p.active(p.bold(text)) : p.muted(text), () => select(tab));
    if (line.columns < cols) line.add(" ");
  }
  return line;
}

const KEYS: readonly (readonly [string, ...string[]])[] = [
  ["1–{tabs}, Tab", "another tab"],
  ["↑ ↓, j k", "move the selection", "go through the groups"],
  ["← →, h l", "fold and unfold", "another step", "to the list and the reader"],
  ["Home, End", "the first", "the latest"],
  ["Enter, Space", "open what is selected"],
  ["Esc", "close the details", "end a search"],
  ["a, t, r", "all agents or the main session", "light or dark", "read anew"],
  ["q, Ctrl+C", "close the dashboard"],
];
const SPECIAL: typeof KEYS = [
  ["f, /", "another filter", "search"],
  ["x, w", "fold thinking and tools", "wrap long lines"],
  ["[ ], + −", "another script", "zoom into its calls"],
  ["Mouse", "click tabs, rows and filters", "scroll with the wheel"],
];

export function help(tabs: readonly Tab[], cols: number, p: Palette): Group[] {
  const facts = (keys: typeof KEYS) =>
    keys.map(([name, ...remarks]) => ({ name: name.replace("{tabs}", String(tabs.length)), remarks }));
  return [group("Keys", facts(KEYS), cols, p), group("Inspector, Codemode and mouse", facts(SPECIAL), cols, p)];
}

export function waitingLines(p: Palette): string[] {
  return [p.accent("Connecting to the session…"), p.muted("The figures come with the first answer of Pi.")];
}

/** The keys of a tab. Those that do not fit are left out, but never the one that leads away. */
export function footer(tab: Tab, p: Palette, cols: number, tabs: number): string {
  const prompt = tab.prompt?.(p);
  if (prompt !== undefined) return prompt;
  const words = ([key, does]: Hint): string => `${p.fg2(key.replace("{tabs}", String(tabs)))} ${p.muted(does)}`;
  const last = tab.hints.at(-1);
  const end = last ? words(last) : "";
  let line = "";
  for (const hint of tab.hints.slice(0, -1)) {
    const longer = `${line}${words(hint)}   `;
    if (cellWidth(longer) + cellWidth(end) <= cols) line = longer;
  }
  return line + end;
}
