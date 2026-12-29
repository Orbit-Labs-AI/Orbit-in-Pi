import { VERSION, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { IDENTITY } from "../identity.ts";
import { notify, UsageError, type Candidate, type Subcommand } from "../kit/command/hub.ts";
import type { VersionLog } from "../kit/lifecycle/record.ts";
import { settingsCommands } from "../kit/settings/commands.ts";
import type { Settings } from "../settings.ts";
import { sample, showDemo, type DemoName } from "./demo.ts";
import type { RichSession } from "./session.ts";

interface CommandHost {
  readonly pi: ExtensionAPI;
  readonly settings: Settings;
  readonly log: VersionLog;
  session(): RichSession | undefined;
}

type Run = (session: RichSession, argument: string, ctx: ExtensionCommandContext) => void | Promise<void>;

const words = (...names: string[]): Candidate[] => names.map((word) => ({ word }));

/** Files and commands both accepted the old spelling, including `/rich reset enabled`. */
function preferences(settings: Settings): Subcommand[] {
  const current = (words: readonly string[]) => {
    const [first, ...rest] = words;
    const key = first && settings.keys.find((name) => settings.setting(name).text.formerly?.includes(first));
    return key ? [key, ...rest] : words;
  };
  return settingsCommands(settings, { identity: IDENTITY }).map((command): Subcommand => ({
    ...command,
    complete: (words) => command.complete?.(current(words)),
    run(input, ctx) {
      const words = current(input.words);
      return command.run(words === input.words ? input : { words, text: words.join(" ") }, ctx);
    },
  }));
}

/** The subcommands of `/rich` beside those every package has. */
export function richCommands(host: CommandHost): Subcommand[] {
  /** Everything here works on what a TUI session shows; `options` are the only arguments it takes, if any are named. */
  const inSession = (
    name: string,
    about: string,
    run: Run,
    options: readonly string[] = [],
    free = false,
  ): Subcommand => ({
    name,
    about,
    ...(options.length ? { takes: `[${[...options, ...(free ? ["<n>"] : [])].join("|")}]` } : {}),
    complete: (before) => (before.length ? undefined : words(...options)),
    run: ({ text }, ctx) => {
      const session = host.session();
      if (!session) {
        notify(
          ctx,
          `${IDENTITY.product} works in Pi's terminal interface; RPC, JSON and print output stay as they are.`,
        );
        return undefined;
      }
      if (text && !free && !options.includes(text))
        throw new UsageError(`${name} takes ${options.length ? options.join(" or ") : "no argument"}.`);
      return run(session, text, ctx);
    },
  });
  const turn = (name: "on" | "off", about: string): Subcommand => ({
    name,
    about,
    run: (_input, ctx) => {
      host.settings.set("general.enabled", name === "on");
      notify(ctx, `${IDENTITY.product} is ${name}.`);
    },
  });
  return [
    inSession("status", "What is drawn how, and why", (session, _argument, ctx) => openStatus(host, session, ctx)),
    turn("on", "Turn rich content on"),
    turn("off", "Back to native rendering, editing and paste"),
    inSession(
      "view",
      "Pictures, diagrams, documents and artifacts of the session in the viewer",
      (session, argument) =>
        session.view((viewer) => (argument ? viewer.openMarkdown(sample("overview")) : viewer.openSession())),
      ["demo"],
    ),
    inSession(
      "attachments",
      "Open the session gallery at the draft or latest attachment",
      (session, argument) => {
        if (!argument) return session.viewAttachments();
        session.attachments.clear();
        session.scope.notify("Stored attachments cleared; the chips left in the draft are plain text.");
      },
      ["clear"],
    ),
    inSession(
      "copy",
      "Copy code, tables or formulas of the last answer without frames",
      (session, argument, ctx) => session.answers.copy(argument, ctx),
      ["all", "last"],
      true,
    ),
    inSession("source", "The last answer as Markdown", (session, _argument, ctx) => session.answers.source(ctx)),
    inSession("select", "Choose one or more blocks in the chat or viewer", (session) => session.replies.select()),
    inSession("reply", "Reply to selected text, or pick the clipboard or a part of the last answer", (session) =>
      session.replies.reply(),
    ),
    inSession("aside", "Ask about a passage in a side conversation, or take its answer back from one", (session) =>
      session.replies.aside(),
    ),
    ...(["preview", "export"] as const).map((name) =>
      inSession(
        name,
        name === "preview"
          ? "The last answer as a web page in the browser"
          : "The last answer as a private web page file",
        (session, argument, ctx) => session.answers.page(name, argument ? sample("overview") : undefined, ctx),
        ["demo"],
      ),
    ),
    inSession(
      "setup",
      "What this terminal can show; install adds Ghostty, rex lets Rex bring the viewer's pane back",
      ({ setup, saved }, argument, ctx) => {
        if (argument === "rex") return setup.rex(ctx, host.log, saved?.block);
        return argument ? setup.install(ctx, host.log) : setup.report();
      },
      ["install", "rex"],
    ),
    inSession(
      "demo",
      "Samples in the transcript that the model never sees",
      (session, argument) => {
        showDemo(host.pi, (argument || "demo") as DemoName);
        session.renderer?.refresh();
      },
      ["math", "blocks"],
    ),
    inSession("repaint", "Send every picture to the terminal again", (session) => {
      session.repaint();
      session.scope.notify("Owned images and visual caches cleared; current content renders again.");
    }),
    ...preferences(host.settings),
  ];
}

async function openStatus(host: CommandHost, session: RichSession, ctx: ExtensionCommandContext): Promise<void> {
  const [{ statusOf }, { showStatus }] = await Promise.all([
    import("./status-report.ts"),
    import("./status-screen.ts"),
  ]);
  const install = host.log.read();
  const restart = await session.setup.afterRestart(session.saved.block);
  await showStatus(ctx.ui, (mode) => statusOf(session, { mode, install, pi: VERSION, restart }));
}
