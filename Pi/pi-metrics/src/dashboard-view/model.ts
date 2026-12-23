import type { DashboardModelParams, DashboardModelRates } from "../protocol/snapshot.ts";
import { field } from "./cells.ts";
import { fmtBytes, fmtMs, fmtTok, providerPrefix } from "./format.ts";
import type { Palette } from "./palette.ts";
import { group, type Fact, type Group, type Remark } from "./sheet.ts";

/** The model that answers, with its provider and without. */
export function modelNames(model: DashboardModelParams | undefined): string[] {
  if (!model?.id) return [];
  const id = model.responseModel ?? model.id;
  return [field(model, providerPrefix(model.provider) + id), field(model, id)];
}

function prices(rates: DashboardModelRates, source: DashboardModelParams["costSource"], p: Palette): Remark[] {
  const { input, output, cacheRead, cacheWrite, cacheWrite1h, imageOutput, activeTierAbove } = rates;
  return [
    `$${input} input`,
    `$${output} output`,
    `$${cacheRead} cache read`,
    `$${cacheWrite} cache write`,
    cacheWrite1h !== null && `$${cacheWrite1h} for 1 hour`,
    imageOutput !== null && `$${imageOutput} images`,
    activeTierAbove !== null && p.warn(`! above ${fmtTok(activeTierAbove)} tokens`),
    source === "fallback" && p.warn("! those of a similar model"),
  ];
}

/** What the model was told and what it can take. Settings that are off or as usual are not worth a row. */
export function modelGroup(m: DashboardModelParams, cols: number, p: Palette): Group {
  const { settings, promptCache, inputLimits: limits } = m;
  const lifetimes = [promptCache?.shortTtlMs, promptCache?.longTtlMs].filter((ms): ms is number => Boolean(ms));
  const routed = m.providerThinkingLevel !== m.thinkingLevel && m.providerThinkingLevel;
  const warming = settings.cacheWarming && settings.cacheWarming !== "off" && field(settings, settings.cacheWarming);
  const codemode = settings.codemodeMode && settings.codemodeMode !== "off" && field(settings, settings.codemodeMode);
  const facts: (Fact | false)[] = [
    Boolean(m.id && m.responseModel && m.responseModel !== m.id) && {
      name: "Answers as",
      remarks: [p.fg2(field(m, m.responseModel ?? ""))],
    },
    Boolean(m.thinkingLevel && m.thinkingLevel !== "off") && {
      name: "Thinking",
      remarks: [
        p.fg2(field(m, m.thinkingLevel ?? "")),
        routed && `sent as ${field(m, routed)}`,
        m.thinkingBudget && `${fmtTok(m.thinkingBudget)} at most`,
      ],
    },
    Boolean(m.contextWindow) && {
      name: "Window",
      remarks: [
        p.fg2(fmtTok(m.contextWindow)),
        m.reserveTokens && `${fmtTok(m.reserveTokens)} kept free`,
        m.maxTokens && `${fmtTok(m.maxTokens)} per answer`,
      ],
    },
    m.rates !== null && { name: "Per 1M tokens", remarks: prices(m.rates, m.costSource, p) },
    lifetimes.length > 0 && {
      name: "Cache lives",
      remarks: [p.fg2(lifetimes.map((ms) => fmtMs(ms)).join(" or ")), warming && `kept warm: ${warming}`],
    },
    Boolean(codemode) && { name: "Codemode", remarks: [codemode] },
    settings.autoCompaction === false && { name: "Compaction", remarks: [p.warn("! not by itself")] },
    Boolean(limits || m.inputModalities?.length) && {
      name: "Takes",
      remarks: [
        m.inputModalities?.map((kind) => field(m, kind)).join(", "),
        limits?.maxRequestBytes && `${fmtBytes(limits.maxRequestBytes)} per request`,
        limits?.imagesPerMessage && `${limits.imagesPerMessage} images per message`,
        limits?.imagesPerRequest && `${limits.imagesPerRequest} images per request`,
      ],
    },
  ];
  const name = m.id ? field(m, providerPrefix(m.provider) + m.id) : "";
  return group("Model", facts, cols, p, { remarks: [p.fg2(name), m.isSubscription && "subscription"] });
}
