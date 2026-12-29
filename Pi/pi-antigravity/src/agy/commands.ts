interface AgyCommand {
  readonly name: string;
  readonly about: string;
  /** Its argument as help shows it; `<…>` is required, `[…]` is not. */
  readonly takes: string;
}

/** AGY's own commands that only take a prompt, each a subcommand here. `/agy run` starts what else AGY offers. */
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

const PROMPT_COMMANDS = new Map([
  ...AGY_COMMANDS.map(({ name, takes }) => [`/${name}`, takes.startsWith("<")] as const),
  ["/swarm", true],
  ["/compact", false],
  ["/usage", false],
]);

export interface PromptCommand {
  readonly command: string;
  readonly args: string;
  /** Stacked under /plan, as in `/plan /swarm <task>`: AGY expands only a command at the very start of a prompt. */
  readonly planned?: true;
}

/** Text can begin with a slash too, so only the names above make a command of it; behind `/agy run`, any name does. */
const COMMAND = /^\s*\/(?:(agy\s+run)\s+\/?)?(\S+)(?:\s+([\s\S]*))?$/i;

function commandOf(prompt: string): PromptCommand | undefined {
  const [, isRun, name = "", rest = ""] = COMMAND.exec(prompt) ?? [];
  const known = `/${name.toLowerCase()}`;
  const command = isRun ? `/${name}` : PROMPT_COMMANDS.has(known) && known;
  return command ? { command, args: rest.trim() } : undefined;
}

export function parsePromptCommand(prompt: string): PromptCommand | undefined {
  const first = commandOf(prompt);
  const stacked = first?.command === "/plan" ? commandOf(first.args) : undefined;
  return stacked && stacked.command !== "/plan" ? { ...stacked, planned: true } : first;
}

/** The prompt AGY expands: the command first, without the /plan it was stacked under. */
export function promptOf({ command, args }: PromptCommand): string {
  return args ? `${command} ${args}` : command;
}

/** AGY would take a command it does not offer for text, and spend a turn on it. */
export const notOffered = (command: string): string => `AGY does not offer ${command} here, so nothing was sent.`;

/** What can be run instead. A running AGY does not see a skill or plugin that is added to a folder it has read. */
export function offerText(offered: readonly { readonly name: string }[]): string {
  const names = [...new Set(offered.map(({ name }) => name))].sort((a, b) => a.localeCompare(b));
  return `It offers: ${names.join(", ") || "nothing"}. A skill or plugin added since Pi started is there after a restart.`;
}

export function needsArgument({ command }: PromptCommand): boolean {
  return PROMPT_COMMANDS.get(command) === true;
}
