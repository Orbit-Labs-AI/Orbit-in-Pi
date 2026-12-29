import { AsyncLocalStorage } from "node:async_hooks";
import { writeSync } from "node:fs";
import { JobQueue, processState } from "../process-state.ts";
import type { PaneProgram, RexClient } from "./client.ts";
import {
  besidePanes,
  balance,
  isWide,
  panesBeside,
  presentBlocks,
  resizeBetween,
  type Beside,
  type Placement,
  type PaneRole,
  type SessionView,
} from "./layout.ts";
import { isLeftOver } from "./leftover.ts";
import { registry, type PaneMark } from "./registry.ts";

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

const roles = () => (registry().roles ??= new Map<string, PaneRole>());

function remember(block: string, { role, mark }: Pick<PaneProgram, "role" | "mark">): string {
  registry().blocks.add(block);
  if (role) roles().set(block, role);
  if (mark) {
    mark.save(block);
    (registry().marks ??= new Map()).set(block, mark);
  }
  return block;
}

function forget(block: string): void {
  registry().blocks.delete(block);
  registry().roles?.delete(block);
  const { marks } = registry();
  marks?.get(block)?.forget(block);
  marks?.delete(block);
}

/** A terminal that hung up refuses even an empty write. `isatty` still takes it for one. */
function hasTerminal(): boolean {
  try {
    writeSync(1, "");
    return true;
  } catch {
    return false;
  }
}

/** The share of Pi's space a first pane takes when nobody chose one. */
const DEFAULT_SHARE = 0.4;
/** What the old pane keeps of its place while the new one opens in it. */
const SLIVER = 0.01;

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

  /** An open pane goes along into another session, which brings it back from now on. */
  mark(block: string, mark: PaneMark): void {
    registry().marks?.get(block)?.forget(block);
    remember(block, { mark });
  }

  #refresh(view: SessionView): string[] {
    const present = presentBlocks(view);
    const { blocks } = registry();
    for (const id of blocks) if (!present.has(id)) forget(id);
    return panesBeside(view, this.#rex.block, [...blocks]);
  }

  /** An empty strip needs no layout query: the split itself checks its anchor. */
  open(program: PaneProgram, first?: Beside): Promise<string> {
    return mutate(async () => {
      const view = registry().blocks.size ? await this.#rex.view() : undefined;
      const panes = view ? this.#refresh(view) : [];
      const custom = view && this.#custom(view, panes, program.role);
      const place = (view && besidePanes(view, panes, roles(), program.role)) ?? (await this.#besidePi(first));
      const block = remember(await this.#rex.open(place, program), program);
      if (panes.length && !custom) await this.#balance();
      return block;
    });
  }

  /** Opens a pane in the exact place of one that a restart of Rex left behind, and closes that one. */
  replace(old: string, program: PaneProgram, waiting?: string): Promise<string> {
    return mutate(async () => {
      const isIdle = async (look: "again" | "squeezed") => {
        if (!(await isLeftOver(this.#rex, old, waiting, look))) throw new Error("The old pane is no longer idle.");
      };
      await isIdle("again");
      const split = { anchor: old, direction: "horizontal", side: "after", ratio: SLIVER } as const;
      const block = await this.#rex.open(split, program);
      try {
        await isIdle("squeezed");
        await this.#rex.run(["block", "close", old]);
      } catch (error) {
        // The waiting pane can have closed itself in the meantime.
        const view = await this.#rex.view().catch(() => undefined);
        if (view && !presentBlocks(view).has(old)) return remember(block, program);
        registry().blocks.add(block);
        if (await this.#rex.close(block)) forget(block);
        throw error;
      }
      return remember(block, program);
    });
  }

  /**
   * True once it is closed. One that Rex did not close stays the strip's own until it is gone. A Pi whose terminal hung up
   * can still be ending when Rex is back: the panes have the same IDs then and wait for the Pi that is resumed there.
   */
  close(block: string | undefined): Promise<boolean> {
    return mutate(async () => {
      if (!this.#rex.owns(block) || (!hasTerminal() && (await this.#rex.hasEnded()))) return false;
      const view =
        registry().blocks.size > 2 && roles().size ? await this.#rex.view().catch(() => undefined) : undefined;
      const custom = view && this.#custom(view, this.#refresh(view));
      const closed = await this.#rex.close(block);
      if (closed) forget(block);
      if (!custom) await this.#balance();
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

  async #besidePi(first: Beside | undefined): Promise<Placement> {
    const wide = first
      ? first.side === "right" || first.side === "left"
      : isWide(await this.#rex.size().catch(() => ({})));
    const share = first?.share ?? DEFAULT_SHARE;
    const before = first?.side === "left" || first?.side === "above";
    return {
      anchor: this.#rex.block,
      direction: wide ? "horizontal" : "vertical",
      side: before ? "before" : "after",
      ratio: before ? share : 1 - share,
    };
  }

  /** A divider that already differs from our proportions was set by the user. */
  #custom(view: SessionView, panes: string[], joining?: PaneRole): boolean {
    const page = joining === "viewer" || panes.some((id) => roles().get(id) === "viewer");
    return page && balance(view, panes, roles()).length > 0;
  }

  /** Unequal panes are a blemish, not a failure. */
  async #balance(): Promise<void> {
    if (!registry().blocks.size) return;
    try {
      const view = await this.#rex.view();
      for (const resize of balance(view, this.#refresh(view), roles())) await this.#rex.resize(resize);
    } catch {
      // The pane is open all the same.
    }
  }
}
