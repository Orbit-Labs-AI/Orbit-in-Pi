import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { DASHBOARD_NEEDS_TERMINAL } from "./dashboard/dashboard.ts";
import type { MetricsEngine } from "./engine/engine.ts";
import { footerState } from "./footer/footer-state.ts";
import { IDENTITY } from "./identity.ts";
import { CommandHub, notify, UsageError, type Subcommand } from "./kit/command/hub.ts";
import { formatKey } from "./kit/keys.ts";
import { maintenanceCommands, type PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import type { UninstallPlan } from "./kit/lifecycle/uninstall.ts";
import { dataDirectory } from "./kit/package.ts";
import { settingsCommands } from "./kit/settings/commands.ts";
import { footerDetails } from "./reports/details.ts";
import { branchSummary } from "./reports/summary.ts";
import { ACCOUNTS_MOVED, hasLeftoverAccounts, type MetricsSettings } from "./settings.ts";
import type { TerminalInterface } from "./terminal-interface.ts";

/** What the subcommands act on. */
interface CommandTargets {
  readonly store: MetricsSettings;
  readonly lifecycle: PackageLifecycle;
  readonly engine: MetricsEngine;
  /** Undefined in a run without one. */
  terminal(): TerminalInterface | undefined;
  /** Ends the pane and every timer; the package goes on. */
  stop(): Promise<void>;
  /** The same for good, before an uninstall. */
  retire(): Promise<void>;
}

const words = (...names: string[]) => names.map((word) => ({ word }));
const PANE_ACTIONS = words("open", "close", "toggle", "focus", "ratio", "side");
const PANE_SIDES = words("right", "left", "below");
const FOOTER_ACTIONS = words("on", "off", "collapse", "expand", "toggle");

/** Everything the footer knows, also what did not fit: in Pi's editor, or as a message where there is none. */
async function showDetails({ engine, terminal }: CommandTargets, ctx: ExtensionCommandContext): Promise<void> {
  engine.sync(ctx);
  const host = terminal()?.footer.host;
  const state = footerState(engine, ctx, host ?? { branch: null, statuses: new Map(), collapsed: false });
  const text = [
    footerDetails(state, ctx.ui.theme, engine.session),
    ...(host ? [] : ["Footer is disabled or replaced; Git branch and extension statuses are unavailable."]),
  ].join("\n");
  if (ctx.mode === "tui") await ctx.ui.editor("Pi Metrics · details · edits are discarded, nothing is sent", text);
  else ctx.ui.notify(text, "info");
}

function viewCommands(targets: CommandTargets): Subcommand[] {
  return [
    {
      name: "summary",
      about: "Requests, TTFT, TPS, tokens, cache and cost of this session; also a bare /metrics",
      run: (_input, ctx) => notify(ctx, branchSummary(targets.engine, ctx)),
    },
    { name: "details", about: "Full numeric details of the footer", run: (_input, ctx) => showDetails(targets, ctx) },
    {
      name: "pane",
      takes: "[open|close|toggle|focus|ratio <20-70>|side <right|left|below>]",
      about: "The live dashboard: a Rex side pane, or an overlay elsewhere",
      complete: ([action, ...more]) => {
        if (action === undefined) return PANE_ACTIONS;
        return action === "side" && !more.length ? PANE_SIDES : undefined;
      },
      run: ({ words: input }, ctx) => {
        const { dashboard } = targets.terminal() ?? {};
        return dashboard ? dashboard.run(input, ctx) : notify(ctx, DASHBOARD_NEEDS_TERMINAL);
      },
    },
    {
      name: "footer",
      takes: "on|off|collapse|expand|toggle",
      about: "Show, hide or fold the footer",
      complete: (input) => (input.length ? undefined : FOOTER_ACTIONS),
      run: ({ text }, ctx) => {
        const actions = FOOTER_ACTIONS.map(({ word }) => word);
        const action = text.toLowerCase();
        if (!actions.includes(action)) throw new UsageError(`footer takes ${actions.join(" | ")}.`);
        targets.terminal()?.footer.run(action, ctx);
      },
    },
    {
      name: "accounts",
      about: "Where account channels are now: Pi Models",
      run: (_input, ctx) => notify(ctx, ACCOUNTS_MOVED),
    },
  ];
}

function uninstallPlan({ store, lifecycle, retire }: CommandTargets): UninstallPlan {
  // Read now: Pi Models may have moved the channels since this session started.
  store.load();
  const notes = store.problem
    ? `config.json cannot be read (${store.problem}); uninstalling deletes it with any account channels it holds. Move it aside first to keep it.`
    : hasLeftoverAccounts(store)
      ? "config.json still holds account channels that Pi Models has not moved yet; uninstalling deletes them. Install Pi Models and start Pi once first to keep them."
      : undefined;
  return {
    paths: [dataDirectory(lifecycle.agentDir, IDENTITY)],
    notes: notes ? [notes] : [],
    stop: retire,
    freeze: () => store.freeze(),
  };
}

export function metricsCommands(targets: CommandTargets): CommandHub {
  const { store, lifecycle, stop } = targets;
  const key = (name: "keys.footer" | "keys.dashboard"): string => formatKey(store.get(name)) || "(none)";
  return new CommandHub(
    {
      identity: IDENTITY,
      about: "Pi Metrics: summary, details, dashboard, footer, settings, update, uninstall",
      bare: "summary",
      notes: () => [
        `Shortcuts: ${key("keys.footer")} footer · ${key("keys.dashboard")} dashboard (change with /metrics set keys.footer|keys.dashboard).`,
      ],
    },
    [
      ...viewCommands(targets),
      ...settingsCommands(store, { identity: IDENTITY }),
      ...maintenanceCommands(lifecycle, { stop, plan: () => uninstallPlan(targets) }),
    ],
  );
}
