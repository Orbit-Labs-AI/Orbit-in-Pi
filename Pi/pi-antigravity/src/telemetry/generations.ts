import { blob, decode, type ProtoMessage } from "./protobuf.ts";
import type { SqliteDatabase } from "./sqlite.ts";

/** What AGY notes about one request to its model, beside the step. */
export interface Generation {
  readonly botId: string;
  readonly modelEnum: number;
  readonly modelSlug: string;
  readonly modelLabel: string;
  readonly ttftMs: number | null;
  readonly streamMs: number | null;
  readonly contextLimit: number;
}

/** The limit at which the backend compacts; a number outside these is another field of another release. */
function contextLimit(request: ProtoMessage): number {
  const limit = request.message(9).message(10).number(4) ?? 0;
  return limit >= 32_000 && limit <= 10_000_000 ? limit : 0;
}

function generation(data: Buffer): Generation {
  const request = decode(data).message(1);
  return {
    botId: request.message(4).text(7),
    modelEnum: request.number(3) ?? 0,
    modelSlug: request.text(19),
    modelLabel: request.text(21),
    ttftMs: request.milliseconds(11),
    streamMs: request.milliseconds(12),
    contextLimit: contextLimit(request),
  };
}

export class Generations {
  readonly #inOrder: Generation[] = [];
  readonly #byBot = new Map<string, Generation>();
  #last = -1;

  get isEmpty(): boolean {
    return this.#inOrder.length === 0;
  }

  /** Takes in what was added; early databases have no such table. */
  load(db: SqliteDatabase): void {
    try {
      const rows = db.prepare("SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx ASC").all(this.#last);
      for (const { idx, data } of rows) {
        if (typeof idx === "number") this.#last = idx;
        const bytes = blob(data);
        if (!bytes) continue;
        const read = generation(bytes);
        this.#inOrder.push(read);
        if (read.botId) this.#byBot.set(read.botId, read);
      }
    } catch {
      // The steps alone still have the tokens.
    }
  }

  /** The one a step names, else the one at its place in the order. */
  of(botId: string, ordinal: number | undefined): Generation | undefined {
    return (botId && this.#byBot.get(botId)) || (ordinal === undefined ? undefined : this.#inOrder[ordinal]);
  }
}
