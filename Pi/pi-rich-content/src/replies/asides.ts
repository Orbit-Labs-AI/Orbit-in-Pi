import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { parseArgs, SessionManager } from "@earendil-works/pi-coding-agent";
import type { SessionScope } from "../host/scope.ts";
import { command, ID_PREFIX } from "../identity.ts";
import { isRecord } from "../kit/json.ts";
import { piCli } from "../kit/pi-cli.ts";
import { RexClient } from "../kit/rex/client.ts";
import { SideStrip } from "../kit/rex/strip.ts";
import { errorMessage } from "../kit/text.ts";
import { ASIDE_NOTE } from "../messages/chips.ts";
import { lastAnswer } from "../messages/last-answer.ts";
import { saidIn } from "./chat-passages.ts";
import type { Mailbox } from "./mailbox.ts";
import { gistOf, passageFrom, replyFrom, type Passage, type Reply } from "./reply.ts";

/** The entry that makes a session a side conversation: it names the chat this one was asked from, and the passage. */
const ENTRY = `${ID_PREFIX}.aside`;
const WIDGET = `${ID_PREFIX}.aside`;
/** Where Pi keeps things. A pane gets its variables from the user's shell, not from the Pi beside it. */
const PLACES = ["PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_OFFLINE"];
const MAX_NAME = 50;
const ANSWERED = "what you answered in a side conversation";
/** The part of the space the first pane beside the chat takes. */
const SHARE = 0.45;

interface Origin {
  /** The chat it was asked from. */
  readonly session: string;
  readonly quote: Reply | undefined;
  /** What is older came along from the chat. */
  readonly since: string;
  /** Whether the user has said anything here. */
  readonly asked: boolean;
}

interface AsidesHost {
  /** Puts a passage at the prompt; false when the prompt cannot take one now. */
  reply(quote: Reply): boolean;
  /** Another program had the terminal: what was sent to it before is gone. */
  repaint(): void;
}

/**
 * Side conversations: a session of their own that knows all that was said and changes nothing here. One runs in a pane
 * beside the chat, or over the chat where there are no panes, and can hand its answer back.
 */
export class Asides {
  readonly #scope: SessionScope;
  readonly #host: AsidesHost;
  readonly #mailbox: Mailbox;
  #sending = false;

  constructor(scope: SessionScope, host: AsidesHost, mailbox: Mailbox) {
    this.#scope = scope;
    this.#host = host;
    this.#mailbox = mailbox;
  }

  /** Whether this chat is one itself. */
  get isAside(): boolean {
    return this.#origin !== undefined;
  }

  /** What the model is told with the first prompt of a side conversation. */
  get note(): string | undefined {
    return this.#origin?.asked === false ? ASIDE_NOTE : undefined;
  }

  /** A side conversation says that it is one, and has its passage at the prompt when it is opened. */
  begin(reloaded: boolean): void {
    const origin = this.#origin;
    if (!origin) return;
    const { ctx } = this.#scope;
    const back = this.#scope.shortcut("keys.aside") || command("aside");
    ctx.ui.setWidget(WIDGET, [
      ctx.ui.theme.fg("muted", `Side conversation · ${back} takes its answer to the main chat · Ctrl+D ends it`),
    ]);
    if (origin.quote && !origin.asked && !reloaded) this.#host.reply(origin.quote);
  }

  /** Whether one began. */
  async open(quote: Reply): Promise<boolean> {
    const cli = piCli();
    const file = this.#scope.ctx.sessionManager.getSessionFile();
    const leaf = this.#scope.ctx.sessionManager.getLeafId();
    if (!cli || !leaf || !file || !existsSync(file)) {
      const why = cli
        ? "this one has not begun, or is not saved. Send a message in a saved session first."
        : "Pi runs inside another program. Start Pi directly in a terminal to use side conversations.";
      this.#scope.notify(`A side conversation is a copy of the chat, and ${why}`, "warning");
      return false;
    }
    try {
      this.#mailbox.listen(true);
      const program = [
        ...cli,
        "--session",
        this.#fork(file, leaf, quote),
        // The same tools, instructions and extensions: another beginning would also be charged in full.
        ...parseArgs(process.argv.slice(2)).resumeFlags,
      ];
      if (!(await this.#beside(program))) await this.#over(program);
      return true;
    } catch (error) {
      this.#scope.notify(`The side conversation did not start: ${errorMessage(error)}`, "warning");
      return false;
    }
  }

  /** Hands a passage, or else the last answer, to the prompt of the main chat, and ends this one once it is there. */
  async handBack(passages: Reply["passages"] | undefined): Promise<void> {
    const { ctx } = this.#scope;
    const origin = this.#origin;
    if (!ctx.isIdle()) {
      this.#scope.notify("Wait for this answer to finish before sending it back.", "warning");
      return;
    }
    const quote = origin && this.#handed(passages?.[0], origin.since);
    if (!quote) {
      this.#scope.notify(
        "There is no answer to send back yet. Ask a question first, or select a passage to send back.",
      );
      return;
    }
    if (this.#sending) return;
    this.#sending = true;
    try {
      const rest = passages?.slice(1).map((part) => this.#handed(part, origin.since)!) ?? [];
      const letter = this.#mailbox.send(origin.session, { passages: [quote, ...rest], comment: "" });
      if (await this.#mailbox.arrived(letter)) {
        if (this.#scope.live) ctx.shutdown();
      } else
        this.#scope.notify(
          "The main chat is not open, or its prompt holds a command. The answer waits, and will be at its prompt then. Reopen the chat or finish the command.",
          "warning",
        );
    } finally {
      this.#sending = false;
    }
  }

  /** What the main chat gets to know of a passage. What came along from there it knows already, and by the same name. */
  #handed(passage: Passage | undefined, since: string): Passage | undefined {
    if (!passage)
      return passageFrom({ text: lastAnswer(this.#scope.ctx, since), source: { kind: "answer", title: ANSWERED } });
    if (saidIn(passage) < Date.parse(since)) return passage;
    const { title } = passage.source;
    const named = title.replace(/^(?:your answer|an earlier answer of yours)/, ANSWERED);
    return {
      ...passage,
      source: { ...passage.source, title: named === title ? `${title} in a side conversation` : named },
    };
  }

  get #origin(): Origin | undefined {
    const branch = this.#scope.ctx.sessionManager.getBranch();
    const at = branch.findLastIndex((entry) => entry.type === "custom" && entry.customType === ENTRY);
    const entry = branch[at];
    if (entry?.type !== "custom" || !isRecord(entry.data) || typeof entry.data.session !== "string") return undefined;
    const asked = branch.slice(at).some((later) => later.type === "message" && later.message.role === "user");
    return { session: entry.data.session, quote: replyFrom(entry.data.quote), since: entry.timestamp, asked };
  }

  /** The chat as it is at this moment. It goes on meanwhile, and its later turns do not belong to the question. */
  #fork(file: string, leaf: string, quote: Reply): string {
    const { sessionManager } = this.#scope.ctx;
    const copy = SessionManager.open(file, sessionManager.getSessionDir());
    const own = copy.createBranchedSession(leaf);
    if (!own) throw new Error("Pi did not save it.");
    copy.appendCustomEntry(ENTRY, { session: sessionManager.getSessionId(), quote });
    copy.appendSessionInfo(`Aside: ${gistOf(quote.passages[0].text).slice(0, MAX_NAME)}`);
    return own;
  }

  /** In a pane at the right; false outside of Rex. */
  async #beside(command: readonly string[]): Promise<boolean> {
    const rex = RexClient.fromEnvironment(this.#scope.exec);
    if (!rex || !(await rex.current())) return false;
    const env = Object.fromEntries(PLACES.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
    const { cwd } = this.#scope.ctx;
    const program = { label: "aside", command, cwd, env, focus: true, inShell: true };
    await new SideStrip(rex).open(program, { side: "right", share: SHARE });
    return true;
  }

  /** Its pane is about to close, and Rex would give the keyboard to the pane beside it, such as the viewer. */
  async returnKeyboard(): Promise<void> {
    const rex = RexClient.fromEnvironment(this.#scope.exec);
    await rex?.run(["block", "focus", rex.block]).catch(() => undefined);
  }

  /** In the terminal of this Pi, which goes on working behind it. */
  async #over([program = "", ...args]: readonly string[]): Promise<void> {
    const { ctx, signal, surface } = this.#scope;
    const { screen } = surface;
    if (!screen) return;
    screen.stop({ preserveScreen: true });
    try {
      const running = spawn(program, args, { cwd: ctx.cwd, signal, stdio: "inherit" });
      await new Promise<void>((resolve, reject) => {
        running.once("error", reject);
        running.once("exit", () => resolve());
      });
    } finally {
      screen.start();
      this.#host.repaint();
      screen.requestRender(true);
    }
  }
}
