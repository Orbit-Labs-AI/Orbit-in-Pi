import type { DashboardDelta, SnapshotPatch, SnapshotSection } from "../protocol/delta.ts";
import type { DashboardSnapshot, ListTotals } from "../protocol/snapshot.ts";

const COALESCE_MS = 16;

/** Items added to the lists of a dashboard, and times that were not known when their turn was sent. */
export type Additions = Pick<SnapshotPatch, "turnsAppend" | "pointsAppend" | "eventsAppend" | "timings">;

interface PatchSource {
  version(): number;
  listTotals(): ListTotals;
  section<S extends SnapshotSection>(name: S): DashboardSnapshot[S];
}

/** What changed since the last patch. A section is built only when it is sent. */
class PendingPatch {
  readonly #sections = new Set<SnapshotSection>();
  readonly #added = {
    turnsAppend: [] as NonNullable<Additions["turnsAppend"]>,
    pointsAppend: [] as NonNullable<Additions["pointsAppend"]>,
    eventsAppend: [] as NonNullable<Additions["eventsAppend"]>,
    timings: [] as NonNullable<Additions["timings"]>,
  };

  add(sections: readonly SnapshotSection[], added: Additions): void {
    for (const section of sections) this.#sections.add(section);
    this.#added.turnsAppend.push(...(added.turnsAppend ?? []));
    this.#added.pointsAppend.push(...(added.pointsAppend ?? []));
    this.#added.eventsAppend.push(...(added.eventsAppend ?? []));
    this.#added.timings.push(...(added.timings ?? []));
  }

  build(source: PatchSource): SnapshotPatch {
    return {
      type: "patch",
      version: source.version(),
      listTotals: source.listTotals(),
      ...Object.fromEntries([...this.#sections].map((name) => [name, source.section(name)])),
      ...Object.fromEntries(Object.entries(this.#added).filter(([, items]) => items.length)),
    };
  }
}

export class DashboardPublisher {
  readonly #source: PatchSource;
  readonly #listeners = new Set<(delta: DashboardDelta) => void>();
  #pending: PendingPatch | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(source: PatchSource) {
    this.#source = source;
  }

  get hasListeners(): boolean {
    return this.#listeners.size > 0;
  }

  subscribe(listener: (delta: DashboardDelta) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      if (!this.hasListeners) this.#drop();
    };
  }

  /** Sends what changed a moment later, together with what changes until then. */
  schedule(sections: readonly SnapshotSection[], added: Additions = {}): void {
    if (!this.hasListeners) return;
    this.#pending ??= new PendingPatch();
    this.#pending.add(sections, added);
    this.#timer ??= setTimeout(() => this.flush(), COALESCE_MS).unref();
  }

  flush(): void {
    const pending = this.#pending;
    this.#drop();
    if (pending && this.hasListeners) this.send(pending.build(this.#source));
  }

  send(delta: DashboardDelta): void {
    for (const listener of this.#listeners) {
      try {
        listener(delta);
      } catch {
        // One dashboard that fails takes nothing from the others.
      }
    }
  }

  dispose(): void {
    this.#drop();
    this.#listeners.clear();
  }

  #drop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = undefined;
  }
}
