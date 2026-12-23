import { AsyncLocalStorage } from "node:async_hooks";
import { JobQueue, processState } from "../process-state.ts";
import type { PaneProgram, RexClient } from "./client.ts";
import {
  besidePanes,
  equalize,
  isWide,
  presentBlocks,
  resizeBetween,
  type Placement,
  type SessionView,
} from "./layout.ts";
import { registry } from "./registry.ts";

type Transaction = { active: boolean; queue: JobQueue };
const transaction = processState(
  "orbit.rex.side-strip.transaction.v1",
  () => new AsyncLocalStorage<Transaction>(),
  (value): value is AsyncLocalStorage<Transaction> => value instanceof AsyncLocalStorage,
);

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const state = registry();
  const run = state.queue.then(job, job);
  state.queue = run.catch(() => undefined);
  return run;
}

function mutate<T>(job: () => Promise<T>): Promise<T> {
  const current = transaction.getStore();
  return current?.active ? current.queue.run(job) : enqueue(job);
}

interface FirstPane {
  readonly side: "right" | "left" | "below";
  /** The pane's share of Pi's space, from 0 to 1. */
  readonly share: number;
}

/** The share of Pi's space a first pane takes when nobody chose one. */
const DEFAULT_SHARE = 0.4;

/**
 * The panes the Orbit packages of a Pi process open beside it. They form one strip and change the layout one after
 * another: when each package split Pi's own pane, three of them left Pi a fifth of the window.
 */
export class SideStrip {
  readonly #rex: RexClient;

  constructor(rex: RexClient) {
    this.#rex = rex;
  }

  async exclusively<T>(job: () => Promise<T>): Promise<T> {
    if (transaction.getStore()?.active) throw new Error("Nested strip transaction.");
    const current = { active: true, queue: new JobQueue() };
    return enqueue(() =>
      transaction.run(current, async () => {
        try {
          return await job();
        } finally {
          current.active = false;
          await current.queue.run(() => undefined);
        }
      }),
    );
  }

  panes(view: SessionView): string[] {
    const present = presentBlocks(view);
    return [...registry().blocks].filter((id) => present.has(id));
  }

  adopt(blocks: Iterable<string>): Promise<void> {
    const ids = [...blocks].filter((id) => this.#rex.other(id));
    return mutate(async () => {
      for (const id of ids) registry().blocks.add(id);
    });
  }

  #refresh(view: SessionView): string[] {
    const present = presentBlocks(view);
    const { blocks } = registry();
    for (const id of blocks) if (!present.has(id)) blocks.delete(id);
    return [...blocks];
  }

  open(program: PaneProgram, first?: FirstPane): Promise<string> {
    return mutate(async () => {
      const view = await this.#rex.view();
      const panes = this.#refresh(view);
      const place = besidePanes(view, panes) ?? (await this.#besidePi(first));
      const block = await this.#rex.open(place, program);
      registry().blocks.add(block);
      if (panes.length) await this.#balance();
      return block;
    });
  }

  close(block: string | undefined): Promise<boolean> {
    return mutate(async () => {
      if (!this.#rex.owns(block)) return false;
      const closed = await this.#rex.close(block);
      if (closed) registry().blocks.delete(block);
      await this.#balance();
      return closed;
    });
  }

  resize(block: string, share: number): Promise<boolean> {
    return mutate(async () => {
      if (!this.#rex.owns(block)) return false;
      try {
        const resize = resizeBetween(await this.#rex.view(), block, this.#rex.block, share);
        if (!resize) return false;
        await this.#rex.resize({ ...resize, ratio: Number(resize.ratio.toFixed(3)) });
        return true;
      } catch {
        return false;
      }
    });
  }

  async #besidePi(first: FirstPane | undefined): Promise<Placement> {
    const wide = first ? first.side !== "below" : isWide(await this.#rex.size().catch(() => ({})));
    const share = first?.share ?? DEFAULT_SHARE;
    const before = first?.side === "left";
    return {
      anchor: this.#rex.block,
      direction: wide ? "horizontal" : "vertical",
      side: before ? "before" : "after",
      ratio: before ? share : 1 - share,
    };
  }

  /** Unequal panes are a blemish, not a failure. */
  async #balance(): Promise<void> {
    try {
      const view = await this.#rex.view();
      for (const resize of equalize(view, this.#refresh(view))) await this.#rex.resize(resize);
    } catch {
      // The pane is open all the same.
    }
  }
}
