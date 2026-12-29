import { delay } from "../system/timer.ts";

export type PaneKey = "swarm-board" | "agy-diff" | "agy-tasks" | "agy-agents" | "agy-artifact";

export interface AgyView {
  readonly key: PaneKey;
  readonly label: string;
  readonly title: string;
  /** The command that opens it; its key binding can be another one on this machine. */
  readonly command: string;
  /** Only to look at: what is typed in the pane does not reach the conversation. */
  readonly isReadOnly: boolean;
  isShown?(screen: string): boolean;
}

function stateOf(screen: string): "setup" | "trust" | "signing in" | "prompt" | "other" {
  const text = screen.toLowerCase();
  if (text.includes("do you trust the contents")) return "trust";
  if (
    text.includes("welcome to antigravity cli!") ||
    text.includes("choose your color scheme") ||
    text.includes("select login method")
  )
    return "setup";
  if (text.includes("signing in")) return "signing in";
  return text.includes("? for shortcuts") || text.includes("shift+tab to cycle") ? "prompt" : "other";
}

const has =
  (...marks: readonly string[]) =>
  (screen: string): boolean => {
    const text = screen.toLowerCase();
    return marks.some((mark) => text.includes(mark));
  };

export const VIEWS = {
  board: {
    key: "swarm-board",
    label: "agy: swarm",
    title: "Swarm board",
    command: "/swarm board",
    isReadOnly: true,
    isShown: has("swarm board", "message board", "esc to close", "workers"),
  },
  tasks: {
    key: "agy-tasks",
    label: "agy: tasks",
    title: "task list",
    command: "/tasks",
    isReadOnly: true,
  },
  agents: {
    key: "agy-agents",
    label: "agy: agents",
    title: "agent list",
    command: "/agents",
    isReadOnly: true,
  },
  diff: {
    key: "agy-diff",
    label: "agy: diff",
    title: "diff",
    command: "/diff",
    isReadOnly: false,
    isShown: has("@@ ", "no changes", "esc to close", "git diff"),
  },
} as const satisfies Record<string, AgyView>;

export interface AgyScreen {
  /** A blank pane may be starting up; undefined means there is no pane to watch. */
  read(): Promise<string | undefined>;
  /** A read-only pane needs to accept both setup answers and the command that opens the view. */
  allowInput?(): Promise<(() => Promise<void>) | undefined>;
  type(text: string): Promise<unknown>;
  enter(): Promise<unknown>;
}

export interface ScreenTiming {
  readonly pollMs: number;
  readonly readyMs: number;
  readonly setupMs: number;
  readonly setupPollMs: number;
  /** Between the command and its Enter, and until the view has drawn. */
  readonly enterMs: number;
  readonly settleMs: number;
}

const TIMING: ScreenTiming = {
  pollMs: 250,
  readyMs: 15_000,
  setupMs: 5 * 60_000,
  setupPollMs: 2_000,
  enterMs: 150,
  settleMs: 350,
};
const TRIES = 2;

/** Opens a view in an agy that starts up. Nothing is ever typed into a screen that is not agy's prompt. */
export async function showView(
  screen: AgyScreen,
  view: AgyView,
  timing: ScreenTiming = TIMING,
  notify?: (message: string) => void,
): Promise<void> {
  let deadline = Date.now() + timing.readyMs;
  let waiting = false;
  let lock: (() => Promise<void>) | undefined;
  try {
    while (Date.now() < deadline) {
      const shown = await screen.read();
      if (shown === undefined) return;
      const state = stateOf(shown);
      const question = state === "setup" || state === "trust";
      if ((question || state === "prompt") && screen.allowInput) lock ??= await screen.allowInput();
      if (state === "prompt" && (!screen.allowInput || lock)) {
        await sendCommand(screen, view, timing);
        return;
      }
      if (question && !waiting) {
        waiting = true;
        deadline = Date.now() + timing.setupMs;
        notify?.(
          state === "setup"
            ? `AGY asks its first questions in the pane once per account, then opens the ${view.title}.`
            : `Answer AGY's question about trusting this folder in the pane to open the ${view.title}.`,
        );
      }
      await delay(waiting ? timing.setupPollMs : timing.pollMs);
    }
  } finally {
    await lock?.();
  }
}

async function sendCommand(screen: AgyScreen, view: AgyView, timing: ScreenTiming): Promise<void> {
  let hasCommand = false;
  for (let tried = 0; tried < TRIES; tried++) {
    // On the second try the command may stand there already, and only its Enter was lost.
    if (!hasCommand && (await screen.type(view.command)) === false) return;
    await delay(timing.enterMs);
    const typed = await screen.read();
    if (typed === undefined || !["prompt", "other"].includes(stateOf(typed))) return;
    await screen.enter();
    await delay(timing.settleMs);
    const next = await screen.read();
    // Without the command itself, whose words are those of the view.
    if (next === undefined || stateOf(next) !== "prompt" || view.isShown?.(next.replaceAll(view.command, ""))) return;
    hasCommand = next.includes(view.command);
  }
}
