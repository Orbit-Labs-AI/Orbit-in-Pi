import type { Line } from "../kit/layout/line.ts";
import type { Look } from "../kit/layout/look.ts";
import { Reader } from "../kit/layout/reader.ts";
import type { Action } from "../kit/layout/view.ts";
import { plural } from "../kit/text.ts";
import type { DashboardSnapshot, DashboardTelemetry } from "../protocol/snapshot.ts";
import { equivalentNote, type Totals } from "../usage/totals.ts";
import type { Mark } from "./colors.ts";
import type { Tab, Update } from "./contract.ts";
import { group, sheet, tiles, type Fact, type Remark, type Tile } from "./figures.ts";
import { fmtMs, fmtPct, fmtRate, fmtTok, fmtUsd } from "./format.ts";
import { modelGroup, modelsGroup, sessionGroup } from "./model.ts";
import { absentTokens, contextFill, deferredCount } from "./parts.ts";

type Draw = (width: number, look: Look) => string[];

const MISSES = [
  ["eviction", "evicted"],
  ["partial", "in part"],
  ["idle_ttl", "expired"],
  ["model_switch", "after a model switch"],
] as const;

const costNote = (totals: Pick<Totals, "cost" | "equivalentCost">): string =>
  equivalentNote(totals)
    .trim()
    .replace(/^\((.*)\)$/, "$1");

/** What the cache is worth, or cost. */
function savings({ cacheHealth }: DashboardTelemetry): Mark | undefined {
  const { savingsUsd, withoutCacheUsd } = cacheHealth;
  if (!(withoutCacheUsd > 0) || Math.abs(savingsUsd) < 1e-10) return undefined;
  const amount = `${fmtUsd(Math.abs(savingsUsd))} (${fmtPct((100 * Math.abs(savingsUsd)) / withoutCacheUsd)})`;
  return savingsUsd < 0 ? ["warning", `! the cache cost ${amount} more`] : ["muted", `cache saved ${amount}`];
}

/** What the running request does right now. */
function speedNow({ session, telemetry: { latency } }: DashboardSnapshot): Remark[] {
  const { waitingMs, liveObsTps, activeTtftMs } = latency;
  if (session.status !== "working") return [];
  if (waitingMs !== null) return [["accent", `waiting ${fmtMs(waitingMs)}`]];
  return [
    Boolean(liveObsTps) && ["accent", `now ≈${fmtRate(liveObsTps)}`],
    activeTtftMs !== null && ["accent", `TTFT ${fmtMs(activeTtftMs)}`],
  ];
}

function keyFigures(snap: DashboardSnapshot, all: boolean): (Tile | false)[] {
  const { agents, telemetry } = snap;
  const { latency, cacheHealth: cache } = telemetry;
  const totals = telemetry[all ? "grandTotals" : "nativeTotals"];
  const hasAgents = agents.totalAgents > 1;
  const { used, win, pct } = contextFill(snap);
  const ttft = latency.latestTtftMs ?? latency.meanTtftMs;
  const rate = latency.effTps ?? latency.retainedEffTps;
  const now = speedNow(snap).filter(Boolean);
  return [
    {
      name: totals.equivalentCost ? "Usage value" : "Cost",
      value: fmtUsd(totals.cost),
      remarks: [costNote(totals), hasAgents && (all ? "with all agents" : "main session alone"), savings(telemetry)],
    },
    (rate !== null || ttft !== null || now.length > 0) && {
      name: latency.effTps === null && rate !== null ? "Last speed" : "Speed",
      value: rate === null ? "not yet" : fmtRate(rate),
      remarks: now.length ? now : [ttft !== null && `TTFT ${fmtMs(ttft)}`],
    },
    win > 0
      ? {
          name: "Context left",
          value: fmtTok(snap.context.remainingTokens ?? win - used),
          color: pct !== null && pct >= 75 ? "warning" : undefined,
          remarks: [`${snap.context.isEstimated ? "≈" : ""}${fmtPct(pct)} of ${fmtTok(win)} used`],
        }
      : { name: "Context", value: used ? fmtTok(used) : "unknown" },
    hasAgents
      ? {
          name: "Agents running",
          value: String(agents.activeAgents),
          color: agents.activeAgents ? "accent" : undefined,
          remarks: [`of ${agents.totalAgents}, with the main session`],
        }
      : cache.latestHitPct !== null && {
          name: "Cache hit",
          value: fmtPct(cache.latestHitPct),
          remarks: [overall(cache)],
        },
  ];
}

/** The hit rate over all requests, where it is not that of the latest. */
function overall({ latestHitPct, cumulativeHitPct }: DashboardTelemetry["cacheHealth"]): string {
  const rate = fmtPct(cumulativeHitPct);
  return rate === fmtPct(latestHitPct) ? "" : `${rate} overall`;
}

const costGroup =
  ({ telemetry, agents }: DashboardSnapshot): Draw =>
  (width, look) => {
    const { nativeTotals: main, grandTotals: total, unresolvedOverlap } = telemetry;
    if (agents.totalAgents < 2) return [];
    const share = (cost: number): Remark => total.cost > 0 && fmtPct((100 * cost) / total.cost);
    return group(
      total.equivalentCost ? "Usage by" : "Spent by",
      [
        { name: "Main session", value: fmtUsd(main.cost), remarks: [share(main.cost), costNote(main)] },
        ...agents.byMode
          .filter(({ mode }) => mode !== "main")
          .map((kind): Fact => ({
            name: kind.agents > 1 ? `${kind.label} × ${kind.agents}` : kind.label,
            value: fmtUsd(kind.costUsd),
            color: kind.nativeIncluded ? "muted" : undefined,
            remarks: [
              kind.nativeIncluded ? "part of the main session" : share(kind.costUsd),
              costNote({ cost: kind.costUsd, equivalentCost: kind.equivalentCost }),
              kind.active > 0 && ["accent", `${kind.active} running`],
              kind.failed > 0 && ["warning", `! ${kind.failed} cut short`],
              plural(kind.turns, "turn"),
            ],
          })),
        unresolvedOverlap && {
          name: "Left out",
          remarks: [["warning", "! agents marked ?"], "they may be in the main session already"],
        },
        agents.rejectedEvents > 0 && {
          name: "Reports",
          value: String(agents.rejectedEvents),
          color: "warning",
          remarks: ["refused, because they fit no request"],
        },
      ],
      width,
      look,
      { value: fmtUsd(total.cost), remarks: [costNote(total)] },
    );
  };

const requestGroup =
  (snap: DashboardSnapshot): Draw =>
  (width, look) => {
    const { latency: l, httpErrors, perModel } = snap.telemetry;
    const requests = perModel.reduce((sum, row) => sum + row.requests, 0);
    const replies = snap.listTotals.points;
    const latest = l.latestTtftMs ?? l.meanTtftMs;
    const errors = httpErrors.reduce((sum, { count }) => sum + count, 0);
    const rate = l.effTps ?? l.retainedEffTps;
    const spread = l.minTtftMs !== l.maxTtftMs && [
      `${fmtMs(l.p50TtftMs)} median`,
      `${fmtMs(l.p95TtftMs)} p95`,
      `${fmtMs(l.meanTtftMs)} mean`,
      `${fmtMs(l.minTtftMs)} to ${fmtMs(l.maxTtftMs)}`,
    ];
    return group(
      "Requests",
      [
        latest !== null && { name: "TTFT", value: fmtMs(latest), remarks: spread || [] },
        l.cachedAvgTtftMs !== null &&
          l.uncachedAvgTtftMs !== null && {
            name: "TTFT on a hit",
            value: fmtMs(l.cachedAvgTtftMs),
            remarks: [`${fmtMs(l.uncachedAvgTtftMs)} without the cache`],
          },
        rate !== null && {
          name: "Speed",
          value: fmtRate(rate),
          remarks: [
            l.effTps === null && "the last one known",
            l.tpotMs !== null && `${l.tpotMs.toFixed(1)}ms per token`,
            ...speedNow(snap),
          ],
        },
        l.coveredRequests < l.totalRequests && {
          name: "Measured",
          value: `${l.coveredRequests} of ${l.totalRequests}`,
        },
        errors > 0 && {
          name: "HTTP errors",
          value: String(errors),
          color: "warning",
          remarks: httpErrors.map(({ status, count }) => `${count} × ${status}`),
        },
      ],
      width,
      look,
      {
        value: requests ? String(requests) : undefined,
        remarks: [replies < requests && plural(replies, "reply", "replies")],
      },
    );
  };

const contextGroup =
  (snap: DashboardSnapshot): Draw =>
  (width, look) => {
    const { context, contents } = snap;
    const { used, win, pct } = contextFill(snap);
    if (!used && !win) return [];
    const { remainingTokens, toCompactionTokens, cacheBoundaryTokens, isEstimated } = context;
    const absent = absentTokens(snap);
    return group(
      "Context",
      [
        win > 0 && {
          name: "Used",
          value: `${isEstimated ? "≈" : ""}${fmtPct(pct, 1)}`,
          remarks: [`${fmtTok(used)} of ${fmtTok(win)}`, isEstimated && "estimated"],
        },
        win > 0 && { name: "Left", value: fmtTok(remainingTokens ?? win - used) },
        toCompactionTokens !== null && { name: "Compacts in", value: fmtTok(toCompactionTokens) },
        cacheBoundaryTokens !== null && {
          name: "Cached",
          value: `~${fmtTok(cacheBoundaryTokens)}`,
          remarks: ["from the start"],
        },
        absent > 0 && {
          name: "Not loaded",
          value: `~${fmtTok(absent)}`,
          remarks: [deferredCount(contents.deferred)],
        },
      ],
      width,
      look,
    );
  };

const cacheGroup =
  ({ telemetry }: DashboardSnapshot): Draw =>
  (width, look) => {
    const { cacheHealth: cache } = telemetry;
    const missed = MISSES.filter(([reason]) => cache.misses[reason] > 0);
    const saved = savings(telemetry);
    return group(
      "Cache",
      [
        cache.latestHitPct !== null && {
          name: "Hit rate",
          value: fmtPct(cache.latestHitPct),
          remarks: [overall(cache), cache.prefixHitPct !== null && `${fmtPct(cache.prefixHitPct)} of the prefix`],
        },
        (cache.eligibleSteps > 0 || missed.length > 0) && {
          name: "Requests hit",
          value: `${cache.hitSteps} of ${cache.eligibleSteps}`,
          remarks: missed.map(([reason, words], i): Mark => [
            "warning",
            `${i ? "" : "! "}${cache.misses[reason]} ${words}`,
          ]),
        },
        (cache.wasteTokens > 0 || cache.wasteUsd > 0) && {
          name: "Misses cost",
          value: fmtUsd(cache.wasteUsd),
          color: "warning",
          remarks: [`${fmtTok(cache.wasteTokens)} tokens sent again`],
        },
        saved !== undefined && {
          name: "Without cache",
          value: fmtUsd(cache.withoutCacheUsd),
          remarks: [saved, "this branch"],
        },
      ],
      width,
      look,
    );
  };

const tokenGroup =
  ({ telemetry }: DashboardSnapshot, all: boolean): Draw =>
  (width, look) => {
    const totals = telemetry[all ? "grandTotals" : "nativeTotals"];
    if (!(totals.totalTokens > 0)) return [];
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
      width,
      look,
      { value: fmtTok(totals.totalTokens) },
    );
  };

const timeGroup =
  ({ telemetry }: DashboardSnapshot): Draw =>
  (width, look) => {
    const { ttftMs, streamMs, toolMs, compactionMs } = telemetry.latency.wallSplit;
    const parts = [
      ["First token", ttftMs],
      ["Answer", streamMs],
      ["Tools", toolMs],
      ["Compaction", compactionMs],
    ] as const;
    const total = parts.reduce((sum, [, ms]) => sum + ms, 0);
    const facts = parts.map(([name, ms]): Fact | false => ms > 0 && { name, value: fmtMs(ms), bar: ms / total });
    return group("Time", facts, width, look, { value: fmtMs(total) });
  };

const scriptGroup =
  ({ codemode }: DashboardSnapshot): Draw =>
  (width, look) => {
    const { activeCount, totalExecutions, peakConcurrency, totalModelCallCostUsd: cost } = codemode;
    if (!totalExecutions) return [];
    return group(
      "Codemode",
      [
        {
          name: "Scripts",
          value: String(totalExecutions),
          remarks: [activeCount > 0 && ["accent", `${activeCount} running`]],
        },
        { name: "Calls at once", value: String(peakConcurrency), remarks: ["at most"] },
        cost > 0 && { name: "Its models", value: fmtUsd(cost) },
      ],
      width,
      look,
    );
  };

/** With fewer rows than this, the key figures stand alone; the groups below say the rest. */
const ROOMY = 14;

/** Everything there is to know in numbers, one sheet that scrolls. */
export class Overview implements Tab {
  readonly label = "Overview";
  readonly about = "cost, speed, context, cache, tokens and time";
  readonly beside = Number.POSITIVE_INFINITY;
  readonly #body = [(width: number, look: Look) => this.#sheet(width, look)];
  readonly #reader = new Reader(() => ({ title: this.label, body: this.#body }));
  #snap: DashboardSnapshot | undefined;
  #all = true;
  #terse = false;

  get actions(): readonly Action[] {
    const hasAgents = (this.#snap?.agents.totalAgents ?? 0) > 1;
    const scope = { key: "a", label: this.#all ? "main session alone" : "with all agents", rank: 1 };
    return [...(hasAgents ? [{ ...scope, run: () => void (this.#all = !this.#all) }] : []), ...this.#reader.actions];
  }

  receive({ snapshot }: Update): void {
    this.#snap = snapshot;
  }

  press(key: string): boolean {
    return this.#reader.press(key);
  }

  scroll(rows: number): void {
    this.#reader.scroll(rows);
  }

  draw(width: number, rows: number, look: Look): Line[] {
    this.#terse = rows < ROOMY;
    return this.#reader.draw(width, rows, look);
  }

  #sheet(width: number, look: Look): string[] {
    const snap = this.#snap;
    if (!snap) return [];
    const groups = [
      costGroup(snap),
      requestGroup(snap),
      contextGroup(snap),
      cacheGroup(snap),
      tokenGroup(snap, this.#all),
      timeGroup(snap),
      scriptGroup(snap),
      modelsGroup(snap.telemetry.perModel),
      modelGroup(snap.model),
      sessionGroup(snap.session),
    ];
    return [
      ...tiles(keyFigures(snap, this.#all), width, look, this.#terse),
      "",
      ...sheet(
        groups.map((draw) => (each: number) => draw(each, look)),
        width,
      ),
    ];
  }
}
