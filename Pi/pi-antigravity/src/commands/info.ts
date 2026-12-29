import type { AcpAvailableCommand } from "../acp/types.ts";
import { UsageError } from "../kit/command/hub.ts";
import { table, type Column } from "../kit/layout/columns.ts";
import { lazy } from "../kit/lazy.ts";
import type { ModelCatalogEntry } from "../models/types.ts";
import { ending } from "../text/cells.ts";
import { needConversation, type CommandCall } from "./call.ts";
import { report, section } from "./report.ts";

const panelModule = lazy(() => import("../kit/layout/show.ts"), "tui");
const listModule = lazy(() => import("../kit/layout/list.ts"), "tui");

const counted = (value: number): string => value.toLocaleString("en-US");
const share = (part: number, whole: number): string => `${(whole > 0 ? (part / whole) * 100 : 0).toFixed(1)}%`;

const MODEL_COLUMNS: readonly Column<ModelCatalogEntry>[] = [
  { head: "Model", min: 16, cell: ({ id }) => id },
  { head: "Name", min: 12, rank: 2, cell: ({ displayName }) => displayName },
  {
    head: "Thinking",
    min: 8,
    rank: 1,
    cell: ({ efforts, isOrchestrator }) => efforts?.join("/") ?? (isOrchestrator ? "orchestrator" : ""),
  },
  { head: "Context", align: "right", cell: ({ contextWindow }) => `${Math.round(contextWindow / 1024)}Ki` },
  { head: "In", align: "right", cell: ({ pricing }) => `$${pricing.input}` },
  { head: "Out", align: "right", cell: ({ pricing }) => `$${pricing.output}` },
  { head: "Cached", align: "right", cell: ({ pricing }) => `$${pricing.cacheRead}` },
];

export async function models(call: CommandCall): Promise<void> {
  const { accounts, catalog } = call.runtime;
  const { ids } = accounts;
  const how = ids.length
    ? `Select one with /model, as ${ids.join("/…, ")}/…; its efforts are Pi's /thinking.`
    : "Sign in with /login → Antigravity (AGY) · add account to use them.";
  await report(call, "Antigravity models", [
    `${how}\nPrices are dollars for a million tokens at API rates.`,
    (width, look) => {
      const plan = table(MODEL_COLUMNS, catalog.entries, width, look);
      return [plan.head, ...catalog.entries.flatMap((entry) => plan.rows(entry))].filter(Boolean);
    },
  ]);
}

export async function context(call: CommandCall): Promise<void> {
  const conversation = needConversation(call.conversation);
  const used = call.telemetry(conversation).readContextBreakdown(conversation.id, call.binding?.lastContextWindow);
  if (!used) throw new UsageError(`AGY has not stored a step of conversation ${conversation.id} yet.`);
  const { occupancyTokens: held, contextWindow, compactionLimit, compactionCount } = used;
  await report(call, "AGY context", [
    section(`Conversation ${conversation.id}`, [
      ["model", used.model],
      ["occupancy", `${counted(held)} / ${counted(contextWindow)} (${share(held, contextWindow)})`],
      [
        "compaction",
        `${counted(held)} / ${counted(compactionLimit)} (${share(held, compactionLimit)}, ${compactionCount} compactions)`,
      ],
      ["steps", counted(used.stepCount)],
      ["input", `${counted(used.inputTokens)} new · ${counted(used.cacheReadTokens)} read from the cache`],
      ["cache writes", counted(used.cacheWriteTokens)],
      ["output", `${counted(used.outputTokens)}, of which reasoning ${counted(used.reasoningTokens)}`],
      ["cache hits", share(used.cacheHitRate, 1)],
      ["API price", `$${used.costUsd.toFixed(4)}`],
    ]),
  ]);
}

const NAME: Column<AcpAvailableCommand> = { head: "", min: 12, cell: ({ name }) => name };

export async function run(call: CommandCall): Promise<void> {
  if (!call.text) return commandList(call);
  await call.runtime.commands.run(`/agy run ${call.text}`, call.ctx);
}

/** What `/agy run` can start. The one the user picks goes into the input field, for its task to be added. */
export async function commandList(call: CommandCall): Promise<void> {
  const { ctx, runtime } = call;
  const offered = await call.waitFor("Asking AGY for its commands…", runtime.commands.offered(ctx));
  if (ctx.mode !== "tui") {
    await report(call, "Commands for /agy run", [
      (width, look) => {
        const plan = table(
          [NAME, { head: "", min: 24, cell: ({ description = "" }) => description }],
          offered,
          width,
          look,
        );
        return offered.flatMap((command) => plan.rows(command));
      },
    ]);
    return;
  }
  const [{ showPanel }, { List }] = await Promise.all([panelModule(), listModule()]);
  const picked = await showPanel<string>(
    ctx.ui,
    (panel) =>
      new List(panel, {
        title: "Commands for /agy run",
        items: () => offered,
        id: ({ name }) => name,
        columns: [
          NAME,
          // As much of it as there is room for; the selected one stands below the list, and in full in the reader.
          { head: "", fill: 200, min: 24, rank: 1, cell: ({ description = "" }, width) => ending(description, width) },
        ],
        note: ({ description }) => description,
        detail: ({ name, description = "" }) => ({ title: name, body: description }),
        empty: "AGY offers no commands here.",
        find: true,
        choose: { label: "use it", run: ({ name }) => panel.close(name) },
      }),
  );
  if (picked) ctx.ui.setEditorText(`/agy run ${picked} `);
}
