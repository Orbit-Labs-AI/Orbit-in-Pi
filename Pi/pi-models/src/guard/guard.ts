import type { ToolResultEvent, ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import type { AuthFile } from "../host/auth-file.ts";
import { isRecord } from "../kit/json.ts";
import { processState } from "../kit/process-state.ts";
import { Redactor } from "./redactor.ts";
import { SecretIndex } from "./secret-index.ts";
import { isLong, storedSecrets } from "./secrets.ts";

type ToolResult = Pick<ToolResultEvent, "content" | "details" | "structuredContent">;

/** Plain data: another release may have left it in the process before a /reload. */
type Seen = Map<string, { readonly slot: string; readonly standalone: boolean }>;

const isHistory = (value: unknown): value is Map<string, Seen> => value instanceof Map;

/** A secret as it is and as JSON and URLs write it. */
function spellings(secret: string): Set<string> {
  const json = JSON.stringify(secret).slice(1, -1);
  return new Set([secret, json, json.replaceAll("/", "\\/"), encodeURIComponent(secret.toWellFormed())]);
}

/**
 * Keeps the credentials in auth.json out of tool results, which Pi stores in the session and sends to the model with
 * every later request. A codemode script's own calls are tool results, too.
 */
export class CredentialGuard {
  readonly #auth: AuthFile;
  readonly #index = new SecretIndex();
  /** Every secret since Pi started, since one that was signed out may still be valid. It only grows. */
  readonly #seen: Seen;
  #indexed = 0;

  constructor(auth: AuthFile) {
    this.#auth = auth;
    const history = processState("orbit.pi-models.credential-history.v2", () => new Map<string, Seen>(), isHistory);
    this.#seen = history.get(auth.path) ?? new Map();
    history.set(auth.path, this.#seen);
    auth.observeSnapshots((content) => {
      for (const [secret, slot] of storedSecrets(content)) {
        const standalone = !isLong(secret);
        for (const form of spellings(secret)) if (!this.#seen.has(form)) this.#seen.set(form, { slot, standalone });
      }
    });
    this.#syncIndex();
  }

  /** What Pi records instead, if the result holds a secret. One that cannot be checked is withheld. */
  check(result: ToolResult): ToolResultEventResult | undefined {
    try {
      return this.#redact(result);
    } catch {
      // The error itself could quote a credential.
      const reason = this.#auth.blocked
        ? `${this.#auth.path} cannot be read, so its credentials could stand here unmasked. Ask the user to repair the file.`
        : "it could not be checked for credentials.";
      return {
        content: [{ type: "text", text: `Pi Models withheld this tool result: ${reason}` }],
        details: {},
        isError: true,
      };
    }
  }

  #redact(result: ToolResult): ToolResultEventResult | undefined {
    this.#auth.read();
    if (this.#auth.blocked) throw new Error("Credential store is unavailable");
    this.#syncIndex();
    if (this.#index.empty) return undefined;
    const redactor = new Redactor(this.#index);
    const content: ToolResult["content"] = result.content.map((block) => {
      const clean = redactor.clean(block);
      if (clean === block) return block;
      if (block.type === "image") return { type: "text", text: "[redacted image]" };
      if (!isRecord(clean) || clean.type !== "text" || typeof clean.text !== "string")
        throw new Error("Invalid tool output");
      return {
        type: "text",
        text: clean.text,
        ...(typeof clean.textSignature === "string" ? { textSignature: clean.textSignature } : {}),
      };
    });
    const newContent = content.some((block, index) => block !== result.content[index]);
    const details = redactor.clean(result.details);
    const structuredContent = redactor.clean(result.structuredContent) as ToolResult["structuredContent"];
    const newStructured = structuredContent !== result.structuredContent;
    if (!newContent && !newStructured && details === result.details) return undefined;
    return {
      ...(newContent ? { content } : {}),
      ...(details === result.details ? {} : { details }),
      // Pi drops structured content when a patch has new content without it.
      ...((newContent || newStructured) && structuredContent !== undefined ? { structuredContent } : {}),
    };
  }

  #syncIndex(): void {
    // Another session of this process may have added some.
    if (this.#indexed === this.#seen.size) return;
    for (const [secret, { slot, standalone }] of [...this.#seen].slice(this.#indexed))
      this.#index.add(secret, slot, standalone);
    this.#indexed = this.#seen.size;
  }
}
