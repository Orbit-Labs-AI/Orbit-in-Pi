import { delay } from "../system/timer.ts";

export type PaneKey = "swarm-board" | "agy-diff" | "agy-tasks" | "agy-agents" | "agy-artifact";

export interface AgyView {
  readonly key: PaneKey;
  readonly label: string;
  /** The command that opens it; its key binding can be another one on this machine. */
  readonly command: string;
  /** Only to look at: what is typed in the pane does not reach the conversation. */
  readonly isReadOnly: boolean;
  isShown(screen: string): boolean;
}

/** Whether agy waits for input. Before that it may ask whether to trust the folder, and an Enter would answer that. */
function isAgyPrompt(screen: string): boolean {
  const text = screen.toLowerCase();
  if (text.includes("signing in") || text.includes("do you trust the contents")) return false;
  return text.includes("? for shortcuts") || text.includes("shift+tab to cycle");
}

const has =
  (...marks: readonly string[]) =>
  (screen: string): boolean =>
    marks.some((mark) => screen.toLowerCase().includes(mark));

const showsDiff = has("@@ ", "no changes", "esc to close", "git diff");

export const VIEWS = {
  board: {
    key: "swarm-board",
    label: "agy: swarm",
    command: "/swarm board",
    isReadOnly: true,
    isShown: has("swarm board", "message board", "esc to close", "workers"),
  },
  tasks: {
    key: "agy-tasks",
    label: "agy: tasks",
    command: "/tasks",
    isReadOnly: true,
    isShown: (screen) => !isAgyPrompt(screen),
  },
  agents: {
    key: "agy-agents",
    label: "agy: agents",
    command: "/agents",
    isReadOnly: true,
    isShown: (screen) => !isAgyPrompt(screen),
  },
  diff: {
    key: "agy-diff",
    label: "agy: diff",
    command: "/diff",
    isReadOnly: false,
    isShown: showsDiff,
  },
} as const satisfies Record<string, AgyView>;

export interface AgyScreen {
  /** What it shows; empty when it cannot be read. */
  read(): Promise<string>;
  type(text: string): Promise<unknown>;
  enter(): Promise<unknown>;
}

export interface ScreenTiming {
  readonly pollMs: number;
  readonly readyMs: number;
  /** Between the command and its Enter, and until the view has drawn. */
  readonly enterMs: number;
  readonly settleMs: number;
}

const TIMING: ScreenTiming = { pollMs: 250, readyMs: 15_000, enterMs: 150, settleMs: 350 };
const TRIES = 2;

/** Opens a view in an agy that starts up. Nothing is ever typed into a screen that is not agy's prompt. */
export async function showView(screen: AgyScreen, view: AgyView, timing: ScreenTiming = TIMING): Promise<void> {
  const deadline = Date.now() + timing.readyMs;
  let shown = await screen.read();
  while (!isAgyPrompt(shown)) {
    if (Date.now() >= deadline) return;
    await delay(timing.pollMs);
    shown = await screen.read();
  }
  for (let tried = 0; tried < TRIES && isAgyPrompt(shown); tried++) {
    // On the second try the command may stand there already, and only its Enter was lost.
    if (!tried || !shown.includes(view.command)) await screen.type(view.command);
    await delay(timing.enterMs);
    await screen.enter();
    await delay(timing.settleMs);
    shown = await screen.read();
    // Without the command itself, whose words are those of the view.
    if (view.isShown(shown.replaceAll(view.command, ""))) return;
  }
}
