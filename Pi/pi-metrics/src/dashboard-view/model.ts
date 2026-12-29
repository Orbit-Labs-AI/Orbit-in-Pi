import { clean } from "../format.ts";
import { table, type Column } from "../kit/layout/columns.ts";
import type { Look } from "../kit/layout/look.ts";
import type {
  DashboardModelParams,
  DashboardModelRates,
  DashboardSessionMeta,
  ModelBreakdownRow,
} from "../protocol/snapshot.ts";
import { equivalentNote } from "../usage/totals.ts";
import { group, type Remark } from "./figures.ts";
import { fmtBytes, fmtMs, fmtTok, fmtUsd, providerPrefix } from "./format.ts";

type Draw = (width: number, look: Look) => string[];

/** The model that answers, with its provider and without. */
export function modelNames(model: DashboardModelParams | undefined): string[] {
  if (!model?.id) return [];
  const id = model.responseModel ?? model.id;
  return [clean(providerPrefix(model.provider) + id), clean(id)];
}

function prices(rates: DashboardModelRates, source: DashboardModelParams["costSource"]): Remark[] {
  const { input, output, cacheRead, cacheWrite, cacheWrite1h, imageOutput, activeTierAbove } = rates;
  return [
    `$${input} input`,
    `$${output} output`,
    `$${cacheRead} cache read`,
    `$${cacheWrite} cache write`,
    cacheWrite1h !== null && `$${cacheWrite1h} for 1 hour`,
    imageOutput !== null && `$${imageOutput} images`,
    activeTierAbove !== null && ["warning", `! above ${fmtTok(activeTierAbove)} tokens`],
    source === "fallback" && ["warning", "! those of a similar model"],
  ];
}

const BILLING = { plan: "subscription", payg: "pay as you go" } as const;

/** What the model was told and what it can take. Settings that are off or as usual are not worth a row. */
export const modelGroup =
  (m: DashboardModelParams): Draw =>
  (width, look) => {
    const { settings, promptCache, inputLimits: limits } = m;
    const lifetimes = [promptCache?.shortTtlMs, promptCache?.longTtlMs].filter((ms): ms is number => Boolean(ms));
    const { cacheWarming: warming, codemodeMode: codemode } = settings;
    const isOn = (value: string | null): value is string => Boolean(value && value !== "off");
    return group(
      "Model",
      [
        Boolean(m.id && m.responseModel && m.responseModel !== m.id) && {
          name: "Answers as",
          remarks: [["text", clean(m.responseModel ?? "")]],
        },
        isOn(m.thinkingLevel) && {
          name: "Thinking",
          remarks: [
            ["text", clean(m.thinkingLevel)],
            m.providerThinkingLevel !== m.thinkingLevel &&
              m.providerThinkingLevel !== null &&
              `sent as ${clean(m.providerThinkingLevel)}`,
          ],
        },
        Boolean(m.contextWindow) && {
          name: "Window",
          remarks: [
            ["text", fmtTok(m.contextWindow)],
            m.reserveTokens && `${fmtTok(m.reserveTokens)} kept free`,
            m.maxTokens && `${fmtTok(m.maxTokens)} per answer`,
          ],
        },
        m.rates !== null && { name: "Per 1M tokens", remarks: prices(m.rates, m.costSource) },
        lifetimes.length > 0 && {
          name: "Cache lives",
          remarks: [
            ["text", lifetimes.map((ms) => fmtMs(ms)).join(" or ")],
            isOn(warming) && `kept warm: ${clean(warming)}`,
          ],
        },
        isOn(codemode) && { name: "Codemode", remarks: [clean(codemode)] },
        settings.autoCompaction === false && { name: "Compaction", remarks: [["warning", "! not by itself"]] },
        Boolean(limits || m.inputModalities?.length) && {
          name: "Takes",
          remarks: [
            m.inputModalities?.map(clean).join(", "),
            limits?.maxRequestBytes && `${fmtBytes(limits.maxRequestBytes)} per request`,
            limits?.imagesPerMessage && `${limits.imagesPerMessage} images per message`,
            limits?.imagesPerRequest && `${limits.imagesPerRequest} images per request`,
          ],
        },
      ],
      width,
      look,
      {
        remarks: [["text", clean(m.id ? providerPrefix(m.provider) + m.id : "none")], m.billing && BILLING[m.billing]],
      },
    );
  };

/** One model has all the figures of the session, so only several are worth a table. */
export const modelsGroup =
  (rows: readonly ModelBreakdownRow[]): Draw =>
  (width, look) => {
    if (rows.length < 2) return [];
    const isShort = new Set(rows.map(({ model }) => model)).size === rows.length;
    const amount = (head: string, cell: (row: ModelBreakdownRow) => string): Column<ModelBreakdownRow> => ({
      head,
      align: "right",
      cell,
    });
    const columns = [
      {
        head: "",
        min: 12,
        cell: (row: ModelBreakdownRow) =>
          (isShort ? row.model : `${row.provider}/${row.model}`) +
          equivalentNote({ cost: row.costUsd, equivalentCost: row.equivalentCost }),
      },
      amount("requests", ({ requests }) => String(requests)),
      amount("input", ({ input }) => fmtTok(input)),
      amount("output", ({ output }) => fmtTok(output)),
      amount("cached", ({ cacheRead }) => fmtTok(cacheRead)),
      ...(rows.some((row) => row.cacheWrite) ? [amount("written", ({ cacheWrite }) => fmtTok(cacheWrite))] : []),
      amount("cost", ({ costUsd }) => fmtUsd(costUsd)),
    ];
    const plan = table(columns, rows, width - 2, look);
    const lines = [plan.head, ...rows.flatMap((row) => plan.rows(row))].filter(Boolean);
    return [look.fg("text", look.bold("Models")), ...lines.map((line) => `  ${line}`)];
  };

/** Names and places in full, which the row above the tabs has no room for. */
export const sessionGroup =
  ({ sessionName, cwd, gitBranch, recordingError }: DashboardSessionMeta): Draw =>
  (width, look) =>
    group(
      "Session",
      [
        sessionName !== null && { name: "Name", remarks: [["text", clean(sessionName)]] },
        { name: "Folder", remarks: [["text", clean(cwd)]] },
        gitBranch !== null && { name: "Branch", remarks: [["text", clean(gitBranch)]] },
        recordingError && { name: "Metrics", remarks: [["warning", "! could not be saved"]] },
      ],
      width,
      look,
    );
