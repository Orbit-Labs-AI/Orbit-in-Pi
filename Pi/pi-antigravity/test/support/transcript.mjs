// Messages of a Pi session. Each gets the next moment, as in a real one.

let clock = 1_700_000_000_000;
const now = () => (clock += 1000);

const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

/** One black dot; Pi drops a picture in a prompt that it cannot read. */
export const DOT = {
  type: "image",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
  mimeType: "image/png",
};

/** A picture in the history, whose data is only its name. */
export const image = (name) => ({ type: "image", data: Buffer.from(name).toString("base64"), mimeType: "image/png" });

export const system = (content, ...tools) => ({
  role: "system",
  content,
  ...(tools.length ? { toolsAdded: tools } : {}),
  timestamp: now(),
});

export const user = (content) => ({ role: "user", content, timestamp: now() });

/** A reply of a model; `content` is text, or blocks. */
export const reply = (content, extra = {}) => ({
  role: "assistant",
  provider: "antigravity-1",
  model: "gemini-4-neon",
  api: "antigravity-acp",
  content: typeof content === "string" ? [{ type: "text", text: content }] : content,
  usage: { ...NO_USAGE, cost },
  stopReason: "stop",
  timestamp: now(),
  ...extra,
});

/** A reply of another provider's model. */
export const claude = (content, extra) =>
  reply(content, { provider: "anthropic", model: "claude-opus-5-6", api: "anthropic-messages", ...extra });

export const call = (id, args = {}, name = "codemode") => ({ type: "toolCall", id, name, arguments: args });

export const result = (toolCallId, content, extra = {}) => ({
  role: "toolResult",
  toolCallId,
  toolName: "codemode",
  content: typeof content === "string" ? [{ type: "text", text: content }] : content,
  isError: false,
  timestamp: now(),
  ...extra,
});

export const tool = (name, description = `About ${name}.`) => ({
  name,
  description,
  parameters: { type: "object", properties: { code: { type: "string" } } },
});

export const CODEMODE = tool("codemode");
