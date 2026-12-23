import type { DashboardSnapshot, DashboardTelemetry, ModelBreakdownRow } from "../protocol/snapshot.ts";
import { equivalentNote } from "../usage/totals.ts";
import { field } from "./cells.ts";
import { Table } from "./columns.ts";
import { contextFill } from "./context-labels.ts";
import type { Frame, Hint, Tab } from "./contract.ts";
import { fmtMs, fmtPct, fmtRate, fmtTok, fmtUsd } from "./format.ts";
import { modelGroup } from "./model.ts";
import type { Palette } from "./palette.ts";
import { group, Groups, groupWidth, tiles, type Fact, type Group, type Tile } from "./sheet.ts";

type CacheHealth = DashboardTelemetry["cacheHealth"];

const MISSES = [
  ["eviction", "evicted"],
  ["partial", "in part"],
  ["idle_ttl", "expired"],
  ["model_switch", "after a model switch"],
] as const;

/** What the cache is worth, in fewer words each time. */
function savings({ savingsUsd, withoutCacheUsd }: CacheHealth, p: Palette): string[] {
  const amount = fmtUsd(Math.abs(savingsUsd));
  if (!(withoutCacheUsd > 0) || Math.abs(savingsUsd) < 1e-10) return [];
  const share = fmtPct((100 * Math.abs(savingsUsd)) / withoutCacheUsd);
  if (savingsUsd < 0)
    return [p.warn(`! the cache cost ${amount} more (${share})`), p.warn(`! ${amount} (${share}) lost`)];
  return [`the cache saved ${amount} (${share})`, `cache saved ${amount}`, `saved ${amount}`];
}

/** The hit rate over all requests, where it is not that of the latest. */
function overall({ latestHitPct, cumulativeHitPct }: CacheHealth): string {
  const rate = fmtPct(cumulativeHitPct);
  return rate === fmtPct(latestHitPct) ? "" : `${rate} overall`;
}

function speedTile({ session, telemetry: { latency } }: DashboardSnapshot, p: Palette): Tile | false {
  const { effTps, retainedEffTps, activeTtftMs, liveObsTps, latestTtftMs, meanTtftMs } = latency;
  const working = session.status === "working";
  const wait = activeTtftMs === null ? "" : fmtMs(activeTtftMs);
  const rate = liveObsTps ? `now ≈${fmtRate(liveObsTps)}` : "";
  // The first token has come once there is a rate; until then the user waits for it.
  const now = rate ? [wait && `${rate}, TTFT ${wait}`, rate] : [wait && `waiting ${wait}`];
  const live = working ? now.flatMap((text) => (text ? [p.accent(text)] : [])) : [];
  const ttft = latestTtftMs ?? meanTtftMs;
  if (effTps === null && retainedEffTps === null && ttft === null && !live.length) return false;
  return {
    name: effTps === null && retainedEffTps !== null ? "Last speed" : "Speed",
    value: effTps === null && retainedEffTps === null ? "not yet" : fmtRate(effTps ?? retainedEffTps),
    remarks: live.length ? live : [ttft !== null && `TTFT ${fmtMs(ttft)}`],
  };
}

function contextTile(snap: DashboardSnapshot): Tile {
  const { used, win, pct } = contextFill(snap);
  if (!(win > 0)) return { name: "Context", value: used ? fmtTok(used) : "not known yet" };
  const share = fmtPct(pct);
  const nearly = pct !== null && pct >= 75;
  return {
    name: "Context left",
    value: fmtTok(snap.context.remainingTokens ?? win - used),
    tone: nearly ? "warn" : undefined,
    remarks: [`${share} of ${fmtTok(win)} used`, `${share} used`],
  };
}

function lastTile({ agents, telemetry: { cacheHealth: cache } }: DashboardSnapshot): Tile | false {
  if (agents.totalAgents > 1)
    return {
      name: "Agents running",
      value: String(agents.activeAgents),
      tone: agents.activeAgents ? "accent" : undefined,
      remarks: [`of ${agents.totalAgents}, with the main session`, `of ${agents.totalAgents}`],
    };
  return (
    cache.latestHitPct !== null && {
      name: "Cache hit",
      value: fmtPct(cache.latestHitPct),
      remarks: [overall(cache)],
    }
  );
}

function costGroup({ telemetry }: DashboardSnapshot, cols: number, p: Palette): Group {
  const { nativeTotals: main, unattributedChildTotals: agents, translator, unresolvedOverlap } = telemetry;
  const split = agents.cost > 0 || agents.totalTokens > 0;
  const note = (totals: typeof main): string => equivalentNote(totals).trim();
  return group(
    "Spent by",
    [
      split && { name: "Main session", value: fmtUsd(main.cost), remarks: [note(main)] },
      split && { name: "Agents", value: fmtUsd(agents.cost), remarks: [note(agents)] },
      translator.attempts > 0 && {
        name: "Translator",
        value: translator.totals ? fmtUsd(translator.totals.cost) : "not told",
        remarks: [
          "billed apart",
          translator.reported < translator.attempts && `${translator.reported} of ${translator.attempts} reported`,
        ],
      },
      unresolvedOverlap && {
        name: "Left out",
        remarks: [p.warn("! agents marked ?"), "they may be in the main session already"],
      },
    ],
    cols,
    p,
  );
}

function cacheGroup({ cacheHealth: cache }: DashboardTelemetry, cols: number, p: Palette): Group {
  const missed = MISSES.filter(([reason]) => cache.misses[reason] > 0);
  const tracked = cache.eligibleSteps > 0 || missed.length > 0;
  return group(
    "Cache",
    [
      cache.latestHitPct !== null && {
        name: "Hit rate",
        value: fmtPct(cache.latestHitPct),
        remarks: [overall(cache), cache.prefixHitPct !== null && `${fmtPct(cache.prefixHitPct)} of the prefix`],
      },
      tracked && {
        name: "Requests hit",
        value: `${cache.hitSteps} of ${cache.eligibleSteps}`,
        remarks: missed.map(([reason, words], i) => p.warn(`${i ? "" : "! "}${cache.misses[reason]} ${words}`)),
      },
      (cache.wasteTokens > 0 || cache.wasteUsd > 0) && {
        name: "Misses cost",
        value: fmtUsd(cache.wasteUsd),
        tone: "warn",
        remarks: [`${fmtTok(cache.wasteTokens)} tokens sent again`],
      },
      cache.withoutCacheUsd > 0 && {
        name: "Without cache",
        value: fmtUsd(cache.withoutCacheUsd),
        remarks: [`instead of ${fmtUsd(cache.withoutCacheUsd - cache.savingsUsd)}`, "this branch"],
      },
    ],
    cols,
    p,
  );
}

function tokenGroup(telemetry: DashboardTelemetry, all: boolean, cols: number, p: Palette): Group {
  const totals = telemetry[all ? "grandTotals" : "nativeTotals"];
  if (!(totals.totalTokens > 0)) return { title: "Tokens", rows: [] };
  return group(
    "Tokens",
    [
      { name: "Input", value: fmtTok(totals.input) },
      {
        name: "Output",
        value: fmtTok(totals.output),
        remarks: [
          totals.reasoning > 0 && `${fmtTok(totals.reasoning)} thinking`,
          totals.imageOutput > 0 && `${fmtTok(totals.imageOutput)} images`,
        ],
      },
      { name: "Cache read", value: fmtTok(totals.cacheRead) },
      totals.cacheWrite > 0 && {
        name: "Cache write",
        value: fmtTok(totals.cacheWrite),
        remarks: [totals.cacheWrite1h > 0 && `${fmtTok(totals.cacheWrite1h)} for 1 hour`],
      },
    ],
    cols,
    p,
    { value: fmtTok(totals.totalTokens) },
  );
}

function requestGroup({ latency: l, httpErrors, perModel }: DashboardTelemetry, cols: number, p: Palette): Group {
  const requests = perModel.reduce((sum, row) => sum + row.requests, 0);
  const latest = l.latestTtftMs ?? l.meanTtftMs;
  const varies = l.minTtftMs !== l.maxTtftMs;
  const errors = httpErrors.reduce((sum, { count }) => sum + count, 0);
  return group(
    "Requests",
    [
      latest !== null && {
        name: "TTFT",
        value: fmtMs(latest),
        remarks: varies
          ? [
              `${fmtMs(l.p50TtftMs)} median`,
              `${fmtMs(l.p95TtftMs)} p95`,
              `${fmtMs(l.meanTtftMs)} mean`,
              `${fmtMs(l.minTtftMs)} to ${fmtMs(l.maxTtftMs)}`,
            ]
          : [],
      },
      l.cachedAvgTtftMs !== null &&
        l.uncachedAvgTtftMs !== null && {
          name: "TTFT on a hit",
          value: fmtMs(l.cachedAvgTtftMs),
          remarks: [`${fmtMs(l.uncachedAvgTtftMs)} without the cache`],
        },
      l.tpotMs !== null && { name: "Per token", value: `${l.tpotMs.toFixed(1)}ms` },
      l.coveredRequests < l.totalRequests && {
        name: "Measured",
        value: `${l.coveredRequests} of ${l.totalRequests}`,
      },
      errors > 0 && {
        name: "HTTP errors",
        value: String(errors),
        tone: "warn",
        remarks: httpErrors.map(({ status, count }) => `${count} × ${status}`),
      },
    ],
    cols,
    p,
    { value: requests ? String(requests) : undefined },
  );
}

function timeGroup({ latency: { wallSplit: split } }: DashboardTelemetry, cols: number, p: Palette): Group {
  const parts: readonly (readonly [string, number])[] = [
    ["First token", split.ttftMs],
    ["Answer", split.streamMs],
    ["Tools", split.toolMs],
    ["Compaction", split.compactionMs],
  ];
  const total = parts.reduce((sum, [, ms]) => sum + ms, 0);
  const facts = parts.map(([name, ms]): Fact | false => ms > 0 && { name, value: fmtMs(ms), bar: ms / total });
  return group("Time", facts, cols, p, { value: fmtMs(total) });
}

/** One model has all the figures of the session, so only several are worth a table. */
function modelsGroup(rows: readonly ModelBreakdownRow[], cols: number, p: Palette): Group {
  if (rows.length < 2) return { title: "Models", rows: [] };
  const short = new Set(rows.map(({ model }) => model)).size === rows.length;
  const table = new Table<ModelBreakdownRow>(cols, p, 17, [
    { head: "requests", width: 11, cell: ({ requests }) => p.fg2(String(requests)) },
    { head: "input", width: 8, cell: ({ input }) => p.fg2(fmtTok(input)) },
    { head: "output", width: 8, cell: ({ output }) => p.fg2(fmtTok(output)) },
    { head: "cached", width: 8, from: 60, cell: ({ cacheRead }) => p.fg2(fmtTok(cacheRead)) },
    { head: "cost", width: 9, cell: ({ costUsd }) => p.fg(fmtUsd(costUsd)) },
  ]);
  return table.group("Models", rows, (row) => p.fg2(field(row, short ? row.model : `${row.provider}/${row.model}`)));
}

export class Overview implements Tab {
  readonly label = "Overview";
  readonly short = "Ovr";
  readonly scoped = true;
  readonly hints: readonly Hint[] = [
    ["1–{tabs}", "tabs"],
    ["↑↓", "groups"],
    ["a", "agents or main"],
    ["t", "theme"],
    ["?", "help"],
    ["q", "close"],
  ];
  readonly #groups = new Groups();

  press(key: string) {
    this.#groups.press(key);
  }

  draw({ snap, cols, p, includeAllAgents: all, bodyRows }: Frame): string[] {
    const { telemetry } = snap;
    const totals = telemetry[all ? "grandTotals" : "nativeTotals"];
    const top = tiles(
      [
        {
          name: `Cost${equivalentNote(totals)}`,
          value: fmtUsd(totals.cost),
          remarks: savings(telemetry.cacheHealth, p),
        },
        speedTile(snap, p),
        contextTile(snap),
        lastTile(snap),
      ],
      cols,
      p,
    );
    const width = groupWidth(cols);
    const groups = [
      costGroup(snap, width, p),
      requestGroup(telemetry, width, p),
      tokenGroup(telemetry, all, width, p),
      cacheGroup(telemetry, width, p),
      modelsGroup(telemetry.perModel, width, p),
      timeGroup(telemetry, width, p),
    ].filter(({ rows }) => rows.length);
    // The last one of an odd number has the whole width to itself.
    groups.push(modelGroup(snap.model, groups.length % 2 ? width : cols, p));
    return [...top, "", ...this.#groups.draw(groups, cols, bodyRows - top.length - 1, p)];
  }
}
