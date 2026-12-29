import { isEffort, type AgyEffort } from "../agy/types.ts";
import { nearestLower } from "../models/efforts.ts";
import { isOrchestratorModel } from "../models/slug.ts";
import type { AgyMode } from "../settings.ts";
import { asNonEmptyString, asRecord, firstString } from "../values.ts";
import { JsonRpcResponseError } from "./jsonrpc.ts";

interface SessionOption {
  readonly value?: string;
  /** Missing for an option AGY has not listed. */
  readonly allowed?: readonly string[];
}

type SessionOptionMap = Map<string, SessionOption>;

function parseSessionOptions(raw: unknown): SessionOptionMap | undefined {
  if (!Array.isArray(raw)) return undefined;
  const options: SessionOptionMap = new Map();
  for (const entry of raw.map(asRecord)) {
    const id = asNonEmptyString(entry.id);
    if (!id) continue;
    const value = asNonEmptyString(entry.currentValue);
    const allowed = (Array.isArray(entry.options) ? entry.options : []).flatMap(
      (option) => asNonEmptyString(option) ?? firstString(asRecord(option).value, asRecord(option).id) ?? [],
    );
    options.set(id, { ...(value ? { value } : {}), allowed });
  }
  return options;
}

export interface WantedOptions {
  readonly model: string;
  readonly effort?: AgyEffort;
  readonly mode: AgyMode;
}

/** The options of one session as AGY has them, so that only a changed one costs a request. */
export class SessionOptions {
  readonly #send: (option: string, value: string) => Promise<unknown>;
  #known: SessionOptionMap = new Map();
  #listed = false;
  /** The mode the host set last, or a later one AGY switched to itself. */
  #mode: string | undefined;

  constructor(send: (option: string, value: string) => Promise<unknown>) {
    this.#send = send;
  }

  /** The mode of this conversation, including a one-turn /plan or a change AGY announced itself. */
  get mode(): string | undefined {
    return this.#known.get("mode")?.value;
  }

  adopt(raw: unknown): boolean {
    const listed = parseSessionOptions(raw);
    if (!listed) return false;
    this.#known = listed;
    this.#listed = listed.size > 0;
    return true;
  }

  /** Whether AGY switched the mode itself: it also reports the one that was just set, which is no news. */
  modeChanged(mode: string): boolean {
    this.#remember("mode", mode);
    if (this.#mode === mode) return false;
    this.#mode = mode;
    return true;
  }

  /** Sets what differs, and returns the effort that applies. The model goes first: it decides whether there are efforts. */
  async sync({ model, effort, mode }: WantedOptions): Promise<string | undefined> {
    await this.#set("model", model);
    const applied = effort && !isOrchestratorModel(model) ? await this.#setEffort(effort) : undefined;
    this.#mode = mode;
    if (this.#offers("mode")) await this.#set("mode", mode);
    return applied;
  }

  /** Before AGY has said what it offers, everything is worth a try. */
  #offers(option: string): boolean {
    return !this.#listed || this.#known.get(option)?.allowed !== undefined;
  }

  async #setEffort(effort: AgyEffort): Promise<string | undefined> {
    if (!this.#offers("thought_level")) return undefined;
    const level = nearestLower(effort, (this.#known.get("thought_level")?.allowed ?? []).filter(isEffort));
    try {
      await this.#set("thought_level", level);
      return level;
    } catch (error) {
      // A model can refuse a level; that AGY does not know the session (-32002) is another matter.
      if (error instanceof JsonRpcResponseError && error.code !== -32002) return undefined;
      throw error;
    }
  }

  async #set(option: string, value: string): Promise<void> {
    if (this.#known.get(option)?.value === value) return;
    if (!this.adopt(asRecord(await this.#send(option, value)).configOptions)) this.#remember(option, value);
  }

  #remember(option: string, value: string): void {
    this.#known.set(option, { ...this.#known.get(option), value });
  }
}
