import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { clean } from "../format.ts";
import { cellWidth, shorten } from "../kit/layout/cells.ts";
import { Line, type Act } from "../kit/layout/line.ts";
import { pack } from "../kit/layout/pack.ts";
import type { FooterState } from "./footer-state.ts";
import {
  agentChip,
  BILLING,
  note,
  costOf,
  contextRisk,
  contextShare,
  modelName,
  performance,
  performanceChips,
  riskColor,
  statuses,
  tokenChips,
  usageChips,
  type Status,
} from "./footer-values.ts";

interface Part {
  readonly text: string;
  readonly rank: number;
  readonly size: number;
}

interface Controls {
  readonly more: Act;
  readonly toggle: Act;
}

const part = (text: string, rank = 0): Part => ({ text, rank, size: cellWidth(text) });

/** Space for Pi's input, chat and other extensions comes before the two extra rows, also on a phone held sideways. */
const SHORT = 20;
const HIGH_RISK = 70;

function shortPath(cwd: string): string {
  const path = relative(homedir(), cwd);
  if (!path) return "~";
  return isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`) ? cwd : `~${sep}${path}`;
}

function location({ cwd, branch, name }: FooterState, theme: Theme): Part[] {
  return [
    part(theme.fg("accent", theme.bold(clean(shortPath(cwd)))), 5),
    ...(branch ? [part(theme.fg("muted", "⎇ " + clean(branch)), 6)] : []),
    ...(name ? [part(theme.fg("text", clean(name)), 7)] : []),
  ];
}

/** Whole figures only. One More button in the first row opens the rest of all three. */
function row(parts: readonly Part[], width: number, gap = 2) {
  const fit = parts.filter(({ size }) => size <= width);
  const { rows } = pack(fit, width + gap, { width: ({ size }) => size + gap, more: () => 0 });
  const shown = rows[0] ?? [];
  return { line: new Line(shown.map(({ text }) => text).join(" ".repeat(gap))), hidden: parts.length - shown.length };
}

function model(state: FooterState, theme: Theme, room: number): Part {
  const whole = modelName(state);
  const paid = state.billing ? BILLING[state.billing] : "";
  const brief = shorten(clean(state.model), Math.max(0, room - paid.length)) + paid;
  return part(theme.fg("muted", cellWidth(whole) <= room ? whole : brief), 3);
}

function notices(active: readonly Status[], theme: Theme, room: number): Part[] {
  return active.map(({ text, warning }) =>
    part(theme.fg(warning ? "warning" : "muted", warning ? shorten(text, room) : text), warning ? 1 : 3),
  );
}

function timing(state: FooterState, theme: Theme, width: number, folded: boolean): Part[] {
  const measured = performance(state);
  const { ttft, rate, qualifier, failure } = measured;
  const speed = rate === null ? "—" : rate.toFixed(1);
  if (!folded) {
    const chips = performanceChips(state, theme, measured);
    if (cellWidth(chips.slice(0, 2).join("  ")) <= width) return chips.map((text, i) => part(text, i < 2 ? 0 : 2));
  }
  const time = theme.fg("muted", "TTFT") + " " + theme.bold(ttft) + note(failure);
  const perSecond = theme.fg("success", "TPS") + " " + theme.bold(speed) + note(qualifier);
  if (cellWidth(time + (folded ? " " : "  ") + perSecond) <= width) return [part(time), part(perSecond)];
  const mark = failure ? theme.fg("error", "!") : "";
  const size = cellWidth(mark + ttft + " " + speed) + 2;
  const last = qualifier === "last" ? (size + 5 <= width ? " last" : "*") : "";
  return [
    part(mark + theme.fg("accent", "◷") + theme.bold(ttft.replace("… ", "…"))),
    part(theme.fg("success", "↯") + theme.bold(speed) + last),
  ];
}

function folded(state: FooterState, theme: Theme, active: readonly Status[], width: number) {
  const problem = active.find(({ warning }) => warning);
  const risk = contextRisk(state);
  const color = riskColor(risk);
  const ctx = contextShare(state, 0);
  const urgent = risk >= HIGH_RISK;
  const reserve = problem ? 2 : 0;
  const label = width >= 42 ? "◫ CTX " : "◫";
  const context = part(theme.fg(color, label + ctx));
  const cost = part(theme.fg("text", costOf(state)), 2);
  const room = width - context.size - reserve - 1;
  const hasPlan = state.totals.equivalentCost || state.agentTotals.equivalentCost;
  // Two prices are worth the labels of the times, where they fit without them.
  const brief = hasPlan ? timing(state, theme, room - cost.size - 1, true) : [];
  const fits = hasPlan && brief.reduce((sum, { size }) => sum + size + 1, cost.size) <= room;
  const times = fits ? brief : timing(state, theme, room, true);
  const spare = width - context.size - times.reduce((n, t) => n + t.size + 1, 0) - 1;
  const warning = problem ? [part(theme.fg("warning", spare >= cellWidth(problem.text) ? problem.text : "!"))] : [];
  const chips = [
    ...warning,
    ...(urgent ? [context] : []),
    ...times.map((item) => ({ ...item, rank: 1 })),
    ...(!urgent ? [context] : []),
    ...notices(active.slice(problem ? 1 : 0), theme, width),
    ...agentChip(state, theme).map((text) => part(text, 4)),
    cost,
    { ...model(state, theme, width), rank: 4 },
    ...location(state, theme),
  ];
  return row(chips, width, 1);
}

function expanded(state: FooterState, theme: Theme, active: readonly Status[], width: number, top: number) {
  const head = row([...location(state, theme), model(state, theme, top)], top);
  const speed = row(
    [...timing(state, theme, width, false), ...tokenChips(state, theme).map((text) => part(text, 3))],
    width,
  );
  const [ctx, cost, ...rest] = usageChips(state, theme);
  const compact = theme.fg(riskColor(contextRisk(state)), `◫ CTX ${contextShare(state, 0)}`);
  const required = [cost, ...active.filter((a) => a.warning).map((a) => a.text)].join("  ");
  const context = ctx && cellWidth(ctx + "  " + required) <= width ? ctx : compact;
  const usage = row(
    [
      part(context),
      ...(cost ? [part(cost, 2)] : []),
      ...rest.map((text) => part(text, 4)),
      ...notices(active, theme, width - cellWidth(context) - 2),
    ],
    width,
  );
  return { line: head.line, hidden: head.hidden + speed.hidden + usage.hidden, below: [speed.line, usage.line] };
}

export function layoutFooter(
  state: FooterState,
  theme: Theme,
  columns: number,
  rows: number,
  controls: Controls,
): Line[] {
  const width = Math.max(0, Math.floor(columns));
  if (!width) return [];
  const low = rows < SHORT;
  const single = state.collapsed || low;
  const arrow = state.collapsed ? "▸" : "▾";
  const toggle = low
    ? ""
    : width >= 72
      ? `[${arrow} ${state.collapsed ? "Expand" : "Collapse"}]`
      : width >= 3
        ? `[${arrow}]`
        : arrow;
  const room = width - cellWidth(toggle);
  const active = statuses(state).filter(({ idle }) => !idle);
  const count = room >= 44;
  const reserve = count ? 7 + String(active.length + 16).length : 6;
  const top = Math.max(0, room - reserve);
  const packed = single
    ? { ...folded(state, theme, active, top), below: [] }
    : expanded(state, theme, active, width, top);
  const { line, hidden } = packed;
  const label = count && hidden ? `More ${hidden}` : "More";
  const more = room >= label.length + 2 ? ` ${label} ` : "";
  line.add(" ".repeat(Math.max(0, room - line.width - more.length)));
  if (more) line.add(theme.fg("accent", theme.bold(more)), controls.more);
  if (toggle) line.add(theme.fg("accent", theme.bold(toggle)), controls.toggle);
  return [line, ...packed.below];
}
