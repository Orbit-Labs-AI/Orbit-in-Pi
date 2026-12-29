import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { SessionScope } from "../host/scope.ts";
import { IDENTITY } from "../identity.ts";
import { editJsonFile, HOST_JSON_BYTES, readJsonFile } from "../kit/json.ts";
import { dataDirectory } from "../kit/package.ts";
import { errorMessage } from "../kit/text.ts";
import { describePassage, replyFrom, type Reply } from "./reply.ts";

interface MailboxHost {
  reply(quote: Reply): boolean;
  arrived(): void | Promise<void>;
}

interface Letter {
  file: string;
  id: string;
}

export class Mailbox {
  readonly #scope: SessionScope;
  readonly #host: MailboxHost;
  readonly #folder: string;
  readonly #name: string;
  #busy = false;
  #queued = false;
  #watcher: FSWatcher | undefined;

  constructor(scope: SessionScope, host: MailboxHost) {
    this.#scope = scope;
    this.#host = host;
    this.#folder = join(dataDirectory(scope.agentDir, IDENTITY), "letters");
    this.#name = this.#filename(scope.ctx.sessionManager.getSessionId());
  }

  #filename(session: string): string {
    return Buffer.from(session).toString("hex") + ".json";
  }

  listen(create = false): void {
    if (this.#watcher || !this.#scope.live) return;
    if (create) mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    if (!existsSync(this.#folder)) return;
    this.#watcher = watch(this.#folder, (_, name) => {
      if (!name || name === this.#name) this.collect();
    });
    this.#watcher.on("error", (err) => {
      this.dispose();
      this.#scope.notify(errorMessage(err), "warning");
    });
    this.collect();
  }

  send(session: string, quote: Reply): Letter {
    const file = join(this.#folder, this.#filename(session));
    // Sending back the same answer again while the other chat is closed leaves only one letter.
    const id = createHash("sha256")
      .update(this.#scope.ctx.sessionManager.getSessionId())
      .update("\0")
      .update(JSON.stringify(quote))
      .digest("hex");
    // The kit claims this session's queue exclusively, recovers a dead owner's claim and replaces the file atomically.
    editJsonFile(file, (queue) => ({ ...queue, [id]: quote }), HOST_JSON_BYTES);
    return { file, id };
  }

  async arrived({ file, id }: Letter): Promise<boolean> {
    const until = performance.now() + 1500;
    while (this.#scope.live) {
      const queue = readJsonFile(file, HOST_JSON_BYTES);
      if (queue.state === "missing" || (queue.state === "read" && !(id in queue.value))) return true;
      if (performance.now() >= until) break;
      await pause(50);
    }
    return false;
  }

  collect(): void {
    if (this.#queued || !this.#watcher) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      const file = join(this.#folder, this.#name);
      if (!this.#watcher || !this.#scope.live || !existsSync(file)) return;
      try {
        let [arrived, taken] = [false, false];
        editJsonFile(
          file,
          (queue) => {
            if (!queue) return;
            for (const [id, data] of Object.entries(queue)) {
              const quote = replyFrom(data);
              if (!quote)
                this.#scope.notify(
                  "A waiting reply could not be read and was discarded. Send it again from the side conversation or viewer.",
                  "warning",
                );
              else if (!this.#host.reply(quote)) {
                if (!this.#busy)
                  this.#scope.notify(
                    "The prompt holds a command. A passage comes to it once that is sent or cleared.",
                    "warning",
                  );
                this.#busy = true;
                break;
              }
              delete queue[id];
              taken = true;
              if (!quote) continue;
              arrived = true;
              this.#busy = false;
              this.#scope.notify("At your prompt: " + describePassage(quote.passages[0]));
            }
            if (!taken) return;
            if (Object.keys(queue).length) return queue;
            rmSync(file);
          },
          HOST_JSON_BYTES,
        );
        if (arrived) void this.#host.arrived();
      } catch (error) {
        this.#scope.notify(errorMessage(error), "warning");
      }
    });
  }

  dispose(): void {
    this.#watcher?.close();
    this.#watcher = undefined;
  }
}
