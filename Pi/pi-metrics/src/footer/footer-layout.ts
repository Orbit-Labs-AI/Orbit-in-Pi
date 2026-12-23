import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { clean } from "../format.ts";
import type { FooterState } from "./footer-state.ts";
import {
  agentChip,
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

export interface FooterLayout {
  readonly lines: string[];
  readonly button: { readonly start: number; readonly end: number };
}

const GAP = 3;
/** Below this share of a full context, a folded footer has more urgent things to show. */
const HIGH_RISK = 70;

function shortPath(cwd: string): string {
  const path = relative(homedir(), cwd);
  if (!path) return "~";
  return isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`) ? cwd : `~${sep}${path}`;
}

/** As many groups as fit, the first always, and how many are missing. They never wrap: the footer keeps its height. */
function fit(groups: readonly string[], width: number, theme: Theme): string {
  const [first] = groups;
  if (width <= 0 || first === undefined) return "";
  const widths = groups.map(visibleWidth);
  const rest = (missing: number): string => (missing ? `  … +${missing}` : "");
  const all = widths.reduce((sum, size) => sum + size, GAP * (groups.length - 1));
  if (all <= width) return groups.join(" ".repeat(GAP));

  const note = rest(groups.length - 1);
  let used = widths[0] ?? 0;
  if (used + note.length > width) {
    const room = width - note.length;
    return room < 4 ? truncateToWidth(first, width, "…") : truncateToWidth(first, room, "…") + theme.fg("dim", note);
  }
  const shown = [first];
  for (const [index, group] of groups.entries()) {
    if (index === 0) continue;
    const next = used + GAP + (widths[index] ?? 0);
    if (next + rest(groups.length - shown.length - 1).length > width) continue;
    shown.push(group);
    used = next;
  }
  return shown.join(" ".repeat(GAP)) + theme.fg("dim", rest(groups.length - shown.length));
}

/** The end of the path tells more than its beginning. */
function clipPath(path: string, width: number): string {
  const size = visibleWidth(path);
  if (size <= width) return path;
  return width < 2 ? "…" : `…${sliceByColumn(path, size - width + 1, width - 1, true)}`;
}

/** The folder, with the Git branch and the name of the session as far as they fit. */
function location({ cwd, branch, name }: FooterState, theme: Theme, width: number): string {
  if (width <= 0) return "";
  const path = clipPath(clean(shortPath(cwd)), width);
  let text = theme.fg("accent", theme.bold(path));
  for (const detail of [branch ? `⎇ ${clean(branch)}` : "", clean(name ?? "")]) {
    if (!detail) continue;
    if (visibleWidth(text) + GAP + visibleWidth(detail) > width) break;
    text += theme.fg("dim", " · ") + theme.fg("muted", detail);
  }
  return text;
}

/** The location on the left and the model on the right, which gives way when it is long. */
function openHeader(state: FooterState, theme: Theme, width: number): string {
  const model = theme.fg("muted", modelName(state));
  const size = visibleWidth(model);
  const reserved = Math.min(24, Math.floor(width * 0.3));
  if (!size || size > width - reserved - GAP) return location(state, theme, width);
  const left = location(state, theme, width - size - GAP);
  return left + " ".repeat(Math.max(GAP, width - visibleWidth(left) - size)) + model;
}

const statusText = (theme: Theme, { text, warning }: Status): string => theme.fg(warning ? "warning" : "muted", text);

function foldedLine(state: FooterState, theme: Theme, active: readonly Status[], width: number): string {
  const { ttft, rate, qualifier, failure } = performance(state);
  const risk = contextRisk(state);
  const context = theme.fg(riskColor(risk), `◫ CTX ${contextShare(state, 0)}`);
  const speed = `${theme.fg("success", "TPS")} ${theme.bold(rate === null ? "—" : rate.toFixed(1))}${qualifier}${failure}`;
  const groups = [
    `${theme.fg("muted", "TTFT")} ${theme.bold(ttft)}  ${speed}`,
    ...(risk >= HIGH_RISK ? [context] : []),
    ...active.map((status) => statusText(theme, status)),
    ...(state.run?.state === "running" ? [theme.fg("accent", "active")] : []),
    ...agentChip(state, theme),
    ...(risk >= HIGH_RISK ? [] : [context]),
    theme.fg("muted", modelName(state)),
    location(state, theme, width),
  ];
  return fit(groups, width, theme);
}

function usageLine(state: FooterState, theme: Theme, active: readonly Status[], width: number): string {
  const chips = usageChips(state, theme);
  if (!active.length) return fit(chips, width, theme);
  const texts = active.map((status) => statusText(theme, status));
  const wanted = active.reduce((sum, { text }) => sum + visibleWidth(text), GAP * (active.length - 1));
  const statusWidth = Math.min(Math.floor(width * 0.45), Math.max(24, wanted));
  const usageWidth = Math.max(0, width - statusWidth - GAP);
  if (usageWidth < 4) return fit(texts, width, theme);
  const usage = fit(chips, usageWidth, theme);
  const pad = " ".repeat(Math.max(0, usageWidth - visibleWidth(usage)));
  return usage + pad + theme.fg("dim", " │ ") + fit(texts, statusWidth, theme);
}

function buttonLabel(collapsed: boolean, width: number): string {
  const arrow = collapsed ? "▸" : "▾";
  if (width >= 72) return `[${arrow} ${collapsed ? "Expand" : "Collapse"}]`;
  return width >= 3 ? `[${arrow}]` : arrow;
}

export function layoutFooter(state: FooterState, theme: Theme, columns: number): FooterLayout {
  const width = Math.max(0, Math.floor(columns));
  if (!width) return { lines: [], button: { start: 0, end: 0 } };
  const active = statuses(state).filter(({ idle }) => !idle);
  const label = buttonLabel(state.collapsed, width);
  const start = Math.max(0, width - visibleWidth(label));
  const room = Math.max(0, start - 2);
  const header = state.collapsed ? foldedLine(state, theme, active, room) : openHeader(state, theme, room);
  const pad = " ".repeat(Math.max(0, start - visibleWidth(header)));
  const lines = [header + pad + theme.fg("accent", theme.bold(label))];
  if (!state.collapsed) {
    lines.push(fit([...performanceChips(state, theme), ...tokenChips(state, theme)], width, theme));
    lines.push(usageLine(state, theme, active, width));
  }
  // Pi ends, and writes the lines into a crash log, when one is a single column too wide.
  const safe = lines.map((line) => (visibleWidth(line) > width ? truncateToWidth(line, width, "…") : line));
  return { lines: safe, button: { start, end: width } };
}
