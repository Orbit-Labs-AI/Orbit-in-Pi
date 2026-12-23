import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { AGY_COMMANDS } from "./agy/commands.ts";
import { EFFORTS } from "./agy/types.ts";
import type { BODIES } from "./commands/bodies.ts";
import { ABOUT, IDENTITY } from "./identity.ts";
import { CommandHub, type Candidate, type Subcommand } from "./kit/command/hub.ts";
import { lazy } from "./kit/lazy.ts";
import { maintenanceCommands, type PackageLifecycle } from "./kit/lifecycle/lifecycle.ts";
import { settingsCommands } from "./kit/settings/commands.ts";
import { orchestratorChoices } from "./models/orchestrator.ts";
import type { Plugin } from "./plugin.ts";

const bodiesModule = lazy(() => import("./commands/bodies.ts"));
const uninstallModule = lazy(() => import("./commands/uninstall.ts"));

type Declared = Omit<Subcommand, "name" | "run"> & { readonly name: keyof typeof BODIES };

const words = (...names: readonly string[]): Candidate[] => names.map((word) => ({ word }));

/** The words a subcommand can begin with, from how help shows its arguments: `[<task>|board|close]` has two. */
const choicesIn = (takes = ""): Candidate[] =>
  words(...takes.replace(/^\[|\]$/g, "").split("|")).filter(({ word }) => /^[\w-]+$/.test(word));

function subcommands({ accounts, catalog }: Plugin): Declared[] {
  const ids = (): Candidate[] => words(...accounts.ids);
  return [
    { name: "status", about: "Accounts, processes, bridge, panes and the main settings" },
    {
      name: "accounts",
      takes: "[list|add|remove|rename|login|logout]",
      about: "Google accounts, each with a sign-in and a quota of its own",
      complete: ([action, ...more]) =>
        action === undefined || more.length || ["list", "add"].includes(action) ? undefined : ids(),
    },
    {
      name: "usage",
      takes: "[all|<account>]",
      about: "What is left of an account's quota; no model is asked",
      complete: ([account]) =>
        account === undefined ? [{ word: "all", about: "Every account" }, ...ids()] : undefined,
    },
    { name: "credits", about: "AGY's prepaid credits" },
    { name: "models", about: "AGY's models, their windows and API prices" },
    {
      name: "orchestrator",
      takes: "[<preset>|planner <model>|executor <model>]",
      about: "Use an Orchestrator model, or choose its planner and executor",
      complete: ([role, model, ...more]) => {
        const { presets, models } = orchestratorChoices(catalog.entries);
        if (role === undefined) return words("status", ...presets.keys(), "planner", "executor");
        if (role !== "planner" && role !== "executor") return undefined;
        if (model === undefined) return words(...models[role]);
        return more.length ? undefined : words(...EFFORTS);
      },
    },
    {
      name: "context",
      takes: "[<conversation>]",
      about: "How full AGY's context is, with steps, cache hits and cost",
    },
    {
      name: "swarm",
      takes: "[<task>|board|web|status|close]",
      about: "Run an AGY Swarm of agents, and watch its board",
    },
    {
      name: "btw",
      takes: "<question>",
      about: "Ask AGY something beside the conversation, which stays as it is",
    },
    {
      name: "compact",
      takes: "[--dry-run|--yes|--undo]",
      about: "Shorten the session's conversation, or with a flag the saved ones on disk",
    },
    { name: "unbind", takes: "[all]", about: "Forget the AGY conversations of this Pi session, or of all" },
    { name: "diff", about: "What changed, in AGY's /diff view beside Pi" },
    { name: "tasks", about: "AGY's background tasks and workflows, live" },
    { name: "subagents", about: "The conversation's subagents, live" },
    { name: "artifact", takes: "[<path>]", about: "Open a file AGY wrote" },
    { name: "metrics", about: "AGY's own metrics page, in the browser" },
    { name: "panes", takes: "[close]", about: "The open panes and pages, or close them" },
    { name: "conversations", takes: "[list|clean|compact]", about: "AGY's saved conversations" },
    { name: "remote-control", takes: "[status|start|stop]", about: "AGY's remote control" },
    { name: "mcp", about: "AGY's own MCP servers" },
    { name: "plugins", about: "AGY's plugins" },
    { name: "hooks", about: "AGY's hooks" },
    { name: "permissions", about: "AGY's tool permissions" },
    { name: "skills", about: "AGY's skills, built in and yours" },
    { name: "agents", about: "AGY's custom agents" },
    { name: "changelog", about: "What is new in agy" },
    { name: "commands", about: "The commands AGY offers right now" },
  ];
}

/** Subcommands that are commands of their own while `commands.native` is on. */
export const NATIVE = ["swarm", ...AGY_COMMANDS.map(({ name }) => name), "btw", "diff", "artifact", "usage"];

/** Names of earlier releases. They still run, but help and completion leave them out. */
const FORMER: Readonly<Record<string, string>> = {
  login: "accounts login",
  logout: "accounts logout",
  "close-panes": "panes close",
  profile: "set acp.profile",
  mode: "set acp.mode",
  steer: "set steer.mode",
  "strict-codemode": "set tools.codemodeOnly",
  "auto-swarm-pane": "set rex.swarmPane",
};

export function commandHub(plugin: Plugin, lifecycle: PackageLifecycle): CommandHub {
  const runs = (name: keyof typeof BODIES): Subcommand["run"] => {
    return async (input, ctx) => {
      const [{ BODIES: bodies, CommandCall }, runtime] = await Promise.all([bodiesModule(), plugin.load()]);
      await bodies[name](new CommandCall(runtime, ctx, input));
    };
  };
  const sends =
    (command: string) =>
    async ({ text }: { text: string }, ctx: ExtensionCommandContext) =>
      (await plugin.load()).commands.run(`/${command} ${text}`.trim(), ctx);
  return new CommandHub(
    {
      identity: IDENTITY,
      about: ABOUT,
      bare: "status",
      formerly: FORMER,
      notes: () => [
        "",
        `/agy set commands.native on also makes these commands of their own: ${NATIVE.map((name) => `/${name}`).join(" ")}`,
      ],
    },
    [
      ...subcommands(plugin).map((subcommand): Subcommand => ({
        ...subcommand,
        complete: (before) =>
          subcommand.complete?.(before) ?? (before.length ? undefined : choicesIn(subcommand.takes)),
        run: runs(subcommand.name),
      })),
      ...AGY_COMMANDS.map(({ name, takes, about }) => ({ name, takes, about, run: sends(name) })),
      ...settingsCommands(plugin.settings, { identity: IDENTITY }),
      ...maintenanceCommands(lifecycle, {
        stop: () => plugin.stop(),
        plan: async (ctx) => (await uninstallModule()).uninstallPlan(plugin, ctx),
      }),
    ],
  );
}
