import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import type { AgyCli } from "../agy/cli.ts";
import { readJsonRecord } from "../kit/json.ts";
import { writeState } from "../state/files.ts";
import { modelsCachePath } from "../state/paths.ts";
import { asString, finiteNumber } from "../values.ts";
import { completed, entriesFromRaw, FALLBACK_MODELS_RAW, isIncomplete, type ListingOptions } from "./listing.ts";
import type { ModelCatalogEntry } from "./types.ts";

type RefreshContext = Partial<Parameters<NonNullable<ProviderConfig["refreshModels"]>>[0]>;

const HOUR_MS = 60 * 60_000;
const STALE_MS = 6 * HOUR_MS;
/** A run that ends before a refresh in the background would waits for one when its list is this old. */
const OUTDATED_MS = 7 * 24 * HOUR_MS;
/** After such a wait gave nothing (offline, signed out), short runs do not wait again for this long. */
const RETRY_MS = HOUR_MS;
const COOLDOWN_MS = 30_000;
const TIMEOUT_MS = 8_000;
const MAX_OUTPUT = 1024 * 1024;

/** models-cache.json: what `agy models` printed, when, and which agy it was. */
interface CacheFile {
  readonly raw: string;
  readonly savedAt: number;
  readonly agy?: string;
  readonly triedAt?: number;
}

function readCache(file: string): CacheFile {
  const { raw, savedAt, agy, triedAt } = readJsonRecord(file);
  const [release, tried] = [asString(agy), finiteNumber(triedAt)];
  return {
    raw: asString(raw) ?? "",
    savedAt: finiteNumber(savedAt) ?? Number.NEGATIVE_INFINITY,
    ...(release ? { agy: release } : {}),
    ...(tried ? { triedAt: tried } : {}),
  };
}

interface CatalogOptions extends ListingOptions {
  readonly cli: AgyCli;
  /** The environment `agy models` runs in: an account that is signed in. */
  readonly environment?: () => NodeJS.ProcessEnv | undefined;
  readonly cacheFile?: string;
  readonly now?: () => number;
}

/** The models of AGY: from agy itself when it answers, else from the cache, else a list this package brings along. */
export class ModelCatalog {
  readonly #options: CatalogOptions;
  readonly #file: string;
  readonly #listeners = new Set<() => void>();
  #entries: readonly ModelCatalogEntry[] = [];
  #running: Promise<boolean> | undefined;
  #triedAt = Number.NEGATIVE_INFINITY;

  constructor(options: CatalogOptions) {
    this.#options = options;
    this.#file = options.cacheFile ?? modelsCachePath();
  }

  get entries(): readonly ModelCatalogEntry[] {
    return this.#entries;
  }

  find(model: string): ModelCatalogEntry | undefined {
    return this.#entries.find(({ id, slug }) => id === model || slug === model);
  }

  onRefresh(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** The list to start with. A due refresh runs in the background; a run too short for that waits for it. */
  async start(options: { shortRun?: boolean } = {}): Promise<void> {
    const cache = this.#fromCache();
    if (process.env.PI_OFFLINE) return;
    const age = this.#now() - cache.savedAt;
    const otherRelease = cache.agy !== this.#options.cli.fingerprint;
    if (options.shortRun && (otherRelease || age >= OUTDATED_MS)) {
      if (this.#now() - (cache.triedAt ?? 0) < RETRY_MS) return;
      if (!(await this.#refresh())) this.#save({ ...readCache(this.#file), triedAt: this.#now() });
    } else if (otherRelease || age >= STALE_MS || isIncomplete(entriesFromRaw(cache.raw))) void this.#refresh();
  }

  /** Pi asks for the list again; `force` is the user's own request, and also right after the last answer it is not repeated. */
  async refresh({ allowNetwork, force, signal }: RefreshContext = {}): Promise<readonly ModelCatalogEntry[]> {
    if (!force) {
      const cache = this.#fromCache();
      const fresh = this.#now() - cache.savedAt < STALE_MS && cache.agy === this.#options.cli.fingerprint;
      if (!fresh && (allowNetwork ?? !process.env.PI_OFFLINE)) void this.#refresh(signal);
      return this.#entries;
    }
    if ((allowNetwork ?? !process.env.PI_OFFLINE) && !signal?.aborted && !this.#justListed())
      await this.#refresh(signal);
    return this.#entries;
  }

  /** After an update of agy, whose new release can add or retire models. */
  async relist(): Promise<void> {
    this.#triedAt = Number.NEGATIVE_INFINITY;
    await this.#refresh();
  }

  #fromCache(): CacheFile {
    const cache = readCache(this.#file);
    const listed = entriesFromRaw(cache.raw, this.#options);
    this.#entries = listed.length
      ? completed(listed, this.#options)
      : entriesFromRaw(FALLBACK_MODELS_RAW, this.#options);
    return cache;
  }

  #justListed(): boolean {
    const { savedAt, agy, raw } = readCache(this.#file);
    const complete = agy === this.#options.cli.fingerprint && !isIncomplete(entriesFromRaw(raw));
    return complete && !this.#running && this.#now() - Math.max(savedAt, this.#triedAt) < COOLDOWN_MS;
  }

  /** Asks agy once, whoever wants it; false when it gave no list or was asked a moment ago. */
  #refresh(signal?: AbortSignal): Promise<boolean> {
    if (this.#running) return this.#running;
    if (this.#now() - this.#triedAt < COOLDOWN_MS) return Promise.resolve(false);
    this.#triedAt = this.#now();
    this.#running = this.#list(signal)
      .catch(() => false)
      .finally(() => {
        this.#running = undefined;
      });
    return this.#running;
  }

  async #list(signal: AbortSignal | undefined): Promise<boolean> {
    const { cli, environment } = this.#options;
    const env = environment?.();
    const { fingerprint } = cli;
    const { code, stdout, truncated } = await cli.run(["models"], {
      timeoutMs: TIMEOUT_MS,
      maxOutput: MAX_OUTPUT,
      ...(env ? { env } : {}),
      ...(signal ? { signal } : {}),
    });
    const listed = code === 0 && !truncated ? entriesFromRaw(stdout, this.#options) : [];
    if (!listed.length) return false;
    // A listing cut short replaces no whole one.
    if (!isIncomplete(listed) || isIncomplete(entriesFromRaw(readCache(this.#file).raw)))
      this.#save({ raw: stdout, savedAt: this.#now(), agy: fingerprint });
    this.#entries = completed(listed, this.#options);
    for (const listener of this.#listeners) this.#tell(listener);
    return true;
  }

  /** A listener may belong to a session Pi has replaced since. */
  #tell(listener: () => void): void {
    try {
      listener();
    } catch {
      // The next load reads the list from the cache.
    }
  }

  #save(cache: CacheFile): void {
    try {
      writeState(this.#file, { ...cache, savedAt: Number.isFinite(cache.savedAt) ? cache.savedAt : 0 });
    } catch {
      // Then agy is asked again at the next start.
    }
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }
}
