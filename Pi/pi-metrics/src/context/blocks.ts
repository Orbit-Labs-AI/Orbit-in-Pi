import { blockLength, blocksOf, contentLength, contentText, lengthOf, preview } from "../content.ts";
import type { JsonRecord } from "../kit/json.ts";
import type { CategoryKey } from "../protocol/snapshot.ts";

/** A part of the context one can look at. Its text is made only when somebody does. */
export interface ContextBlock {
  readonly id: string;
  readonly category: CategoryKey;
  readonly title: string;
  readonly badge: string;
  readonly characters: number;
  /** Added by Pi or an extension, not by the user or the model. */
  readonly harness?: boolean;
  /** Added to this request alone; the session does not have it. */
  readonly ephemeral?: boolean;
  /** Its message in the request; absent for the system prompt and the tools. */
  readonly messageIndex?: number;
  readonly sourcePath?: string;
  text(): string;
}

/** Blocks with the characters each category holds, which can be more than those of its blocks. */
export class BlockIndex {
  readonly #blocks = new Map<CategoryKey, ContextBlock[]>();
  readonly #characters = new Map<CategoryKey, number>();
  readonly #byId = new Map<string, ContextBlock>();

  add(block: ContextBlock): void {
    this.list(block);
    this.count(block.category, block.characters);
  }

  /** Lists a block whose characters were counted with those around it. */
  list(block: ContextBlock): void {
    const blocks = this.#blocks.get(block.category);
    if (blocks) blocks.push(block);
    else this.#blocks.set(block.category, [block]);
    this.#byId.set(block.id, block);
  }

  count(category: CategoryKey, characters: number): void {
    this.#characters.set(category, this.characters(category) + characters);
  }

  characters(category: CategoryKey): number {
    return this.#characters.get(category) ?? 0;
  }

  blocks(category: CategoryKey): readonly ContextBlock[] {
    return this.#blocks.get(category) ?? [];
  }

  get(id: string): ContextBlock | undefined {
    return this.#byId.get(id);
  }
}

const TITLE_LENGTH = 48;

type MessageBlock = Pick<ContextBlock, "category" | "badge" | "title" | "characters" | "harness"> & {
  /** Undefined for the content of the message. */
  readonly text?: string;
};

type Reader = (message: JsonRecord, at: string, ephemeral: boolean) => MessageBlock | undefined;

const named = (value: unknown, otherwise: string): string => (typeof value === "string" ? value : otherwise);

const summary =
  (badge: string, title: string): Reader =>
  ({ summary: text }, at) => ({
    category: "summaries",
    badge,
    title: `${title} ${at}`,
    characters: lengthOf(text),
    harness: true,
    text: String(text ?? ""),
  });

/** What a message of each role is in the context, except the replies, which have several parts. */
const READERS: Readonly<Record<string, Reader>> = {
  user: ({ content }, at, ephemeral) => ({
    category: ephemeral ? "harness_injected" : "user_messages",
    badge: ephemeral ? "ephemeral" : "user",
    title: ephemeral ? `Ephemeral User ${at}` : `User ${at}: ${preview(content, TITLE_LENGTH)}`,
    characters: contentLength(content),
    harness: ephemeral,
  }),
  toolResult: ({ content, toolName }, at, ephemeral) => {
    const tool = named(toolName, "tool");
    const characters = contentLength(content);
    return {
      category: "tool_calls_results",
      badge: tool,
      title: `Result: ${tool} ${at}`,
      characters,
      harness: ephemeral,
    };
  },
  custom: ({ content, customType }, at, ephemeral) => {
    const type = named(customType, "custom");
    return {
      category: "harness_injected",
      badge: ephemeral ? `ephemeral:${type}` : type,
      title: `Injected (${type}) ${at}`,
      characters: contentLength(content),
      harness: true,
    };
  },
  bashExecution: ({ command, output, excludeFromContext }) =>
    excludeFromContext
      ? undefined
      : {
          category: "harness_injected",
          badge: "bash",
          title: `Bash: ${preview(command, TITLE_LENGTH)}`,
          characters: lengthOf(command) + lengthOf(output),
          harness: true,
          text: `$ ${String(command ?? "")}\n${String(output ?? "")}`,
        },
  compactionSummary: summary("compaction", "Compaction Summary"),
  branchSummary: summary("branch", "Branch Summary"),
};

const otherRole = ({ content }: JsonRecord, role: string, at: string): MessageBlock => ({
  category: "harness_injected",
  badge: role,
  title: `${role} ${at}`,
  characters: contentLength(content),
  harness: true,
});

const REPLY_PARTS: readonly { type: string; name: string; category: CategoryKey; title: string }[] = [
  { type: "text", name: "text", category: "assistant_text", title: "Assistant" },
  { type: "thinking", name: "thinking", category: "assistant_thinking", title: "Thinking" },
  { type: "toolCall", name: "tools", category: "tool_calls_results", title: "Tool Calls" },
];

function replyBlocks({ content }: JsonRecord, messageIndex: number, ephemeral: boolean): ContextBlock[] {
  return REPLY_PARTS.flatMap(({ type, name, category, title }) => {
    const parts = blocksOf(content).filter((block) => block.type === type);
    const characters = parts.reduce((sum, block) => sum + blockLength(block), 0);
    if (!characters) return [];
    return {
      id: `msg:${messageIndex}:${name}`,
      category,
      title: `${title} #${messageIndex}`,
      badge: type === "text" ? "assistant" : type,
      characters,
      ephemeral,
      messageIndex,
      text: () => contentText(parts),
    };
  });
}

/** A message as parts of the context; none for one the model does not see. */
export function messageBlocks(message: JsonRecord, messageIndex: number, ephemeral: boolean): ContextBlock[] {
  const role = named(message.role, "unknown");
  if (role === "assistant" && Array.isArray(message.content)) return replyBlocks(message, messageIndex, ephemeral);
  const at = `#${messageIndex}`;
  const read = Object.hasOwn(READERS, role) ? READERS[role] : undefined;
  const block = read ? read(message, at, ephemeral) : otherRole(message, role, at);
  if (!block) return [];
  const { text } = block;
  return [
    {
      ...block,
      id: `${ephemeral ? "ephemeral" : "msg"}:${messageIndex}`,
      ephemeral,
      messageIndex,
      text: () => text ?? contentText(message.content),
    },
  ];
}
