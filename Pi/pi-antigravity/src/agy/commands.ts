import type { AcpProfile } from "./types.ts";

interface AgyCommand {
  readonly name: string;
  readonly about: string;
  /** Its argument as help shows it; `<…>` is required, `[…]` is not. */
  readonly takes: string;
}

/** AGY's own commands that only take a prompt. They need its orchestration profile. */
export const AGY_COMMANDS: readonly AgyCommand[] = [
  { name: "boost", takes: "<task>", about: "Run AGY /boost multi-agent orchestration" },
  { name: "teamwork", takes: "<task>", about: "Run AGY /teamwork multi-agent orchestration" },
  { name: "goal", takes: "<goal>", about: "Run AGY /goal until the goal is finished" },
  { name: "grill-me", takes: "[topic]", about: "Run the AGY /grill-me design interview" },
  { name: "browser", takes: "<task>", about: "Run an AGY /browser task" },
  { name: "learn", takes: "[topic]", about: "Run AGY /learn to capture reusable rules" },
  { name: "schedule", takes: "<spec>", about: "Create or inspect an AGY /schedule timer" },
  { name: "plan", takes: "[task]", about: "Run the next AGY turn in plan mode" },
];

/** What each profile offered over ACP in AGY 1.6.1, until a live session says it. */
export const KNOWN_ACP_COMMANDS: Readonly<Record<AcpProfile, readonly string[]>> = {
  strict: ["plan", "learn", "usage"],
  orchestration: ["swarm", ...AGY_COMMANDS.map(({ name }) => name), "compact", "usage", "skills"],
};

const PROMPT_COMMANDS = new Map([
  ...AGY_COMMANDS.map(({ name, takes }) => [`/${name}`, takes.startsWith("<")] as const),
  ["/swarm", true],
  // Pi has a command of this name, so it is reached through /agy compact.
  ["/compact", false],
]);

export interface PromptCommand {
  readonly command: string;
  readonly args: string;
  /** Stacked under /plan, as in `/plan /swarm <task>`: AGY expands only a command at the very start of a prompt. */
  readonly planned?: true;
}

export function parsePromptCommand(prompt: string): PromptCommand | undefined {
  const [, name = "", rest = ""] = /^\s*(\/[a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/i.exec(prompt) ?? [];
  const command = name.toLowerCase();
  if (!PROMPT_COMMANDS.has(command)) return undefined;
  const args = rest.trim();
  const stacked = command === "/plan" ? parsePromptCommand(args) : undefined;
  return stacked && stacked.command !== "/plan" ? { ...stacked, planned: true } : { command, args };
}

/** The prompt AGY expands: the command first, without the /plan it was stacked under. */
export function promptOf({ command, args }: PromptCommand): string {
  return args ? `${command} ${args}` : command;
}

export function needsArgument({ command }: PromptCommand): boolean {
  return PROMPT_COMMANDS.get(command) === true;
}
