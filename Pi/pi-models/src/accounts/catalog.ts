import { join } from "node:path";
import type { AnyModel, ModelsStoreEntry, Provider, RefreshModelsContext } from "@earendil-works/pi-ai";
import { JsonFile } from "../host/json-file.ts";
import { isRecord } from "../kit/json.ts";
import { JobQueue } from "../kit/process-state.ts";
import type { Alias } from "./alias.ts";
import { SharedRequest } from "./shared-request.ts";

/** The models of an account. Pi's own refresh of the base fetches them; a catalog decides who sees and stores them. */
export interface Catalog {
  /** The same list until it changes. */
  readonly models: readonly AnyModel[];
  refresh(context: RefreshModelsContext): Promise<void>;
}

const TYPES = new Set<unknown>([undefined, "chat", "image", "classifier"]);

const modelsOf = (base: Provider): readonly AnyModel[] => base.getAllModels?.() ?? base.getModels();

function isModelOf(value: unknown, provider: string): value is AnyModel {
  if (!isRecord(value) || value.provider !== provider) return false;
  const { id, api, name, type, baseUrl, input, cost } = value;
  if (
    typeof id !== "string" ||
    typeof api !== "string" ||
    typeof name !== "string" ||
    typeof baseUrl !== "string" ||
    !TYPES.has(type)
  )
    return false;
  const modalities = (list: unknown) =>
    Array.isArray(list) && list.every((item) => item === "text" || item === "image");
  if (
    !modalities(input) ||
    !isRecord(cost) ||
    !["input", "output", "cacheRead", "cacheWrite"].every((rate) => Number.isFinite(cost[rate]))
  )
    return false;
  if (type === "image") return modalities(value.output);
  return (
    Number.isFinite(value.contextWindow) &&
    (type === "classifier" || (typeof value.reasoning === "boolean" && Number.isFinite(value.maxTokens)))
  );
}

function storedCatalog(value: unknown, provider: string): ModelsStoreEntry | undefined {
  if (!isRecord(value) || !Array.isArray(value.models)) return undefined;
  const { lastModified, checkedAt, etag } = value;
  return {
    models: value.models.filter((model) => isModelOf(model, provider)),
    ...(typeof lastModified === "number" ? { lastModified } : {}),
    ...(typeof checkedAt === "number" ? { checkedAt } : {}),
    ...(typeof etag === "string" ? { etag } : {}),
  };
}

/**
 * The pi.dev catalog of a built-in provider. Pi keeps it fresh only while that provider is signed in, so its accounts do:
 * with one request for all of them, from the newest copy any slot of models-store.json holds.
 */
class SharedCatalog implements Catalog {
  readonly #base: Provider;
  readonly #stored: () => readonly unknown[];
  readonly #request = new SharedRequest<void>();
  readonly #writers = new JobQueue();
  #models: readonly AnyModel[];
  #latest: ModelsStoreEntry | undefined;
  #unsaved: ModelsStoreEntry | undefined;
  #restored = "";

  constructor(base: Provider, stored: () => readonly unknown[]) {
    this.#base = base;
    this.#stored = stored;
    this.#models = modelsOf(base);
  }

  get models(): readonly AnyModel[] {
    return this.#models;
  }

  async restore(stored?: ModelsStoreEntry): Promise<void> {
    const newest = this.#newest(stored);
    const stamp = `${newest?.lastModified} ${newest?.checkedAt}`;
    if (!newest || stamp === this.#restored) return;
    this.#restored = stamp;
    await this.#run({ stored: newest, allowNetwork: false, signal: new AbortController().signal });
  }

  async refresh({ stored, allowNetwork, force, signal, publish }: RefreshModelsContext): Promise<void> {
    await this.restore(stored);
    if (!allowNetwork || signal.aborted) return;
    const first = !this.#request.running;
    try {
      const request = { stored: this.#newest(stored), allowNetwork, ...(force ? { force } : {}) };
      await this.#request.join((shared) => this.#run({ ...request, signal: shared }), signal);
    } catch (error) {
      // One account reports for all of them.
      if (first) throw error;
    }
    // A superseded publish returns false. The next waiting account then gets its turn.
    await this.#writers.run(async () => {
      const entry = this.#unsaved;
      if (entry && !signal.aborted && (await publish({ persist: entry })) && this.#unsaved === entry)
        this.#unsaved = undefined;
    });
  }

  async #run(context: Omit<RefreshModelsContext, "publish">): Promise<void> {
    await this.#base.refreshModels?.({
      ...context,
      publish: async ({ persist, update }) => {
        if (context.signal.aborted) return false;
        if (persist) this.#latest = this.#unsaved = persist;
        if (update) {
          update();
          this.#models = modelsOf(this.#base);
        }
        return true;
      },
    });
  }

  /** A check of any copy counts for all. */
  #newest(stored?: ModelsStoreEntry): ModelsStoreEntry | undefined {
    const known = [...this.#stored(), stored, this.#latest].flatMap((copy) => storedCatalog(copy, this.#base.id) ?? []);
    const [newest] = known.sort(
      (a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0) || (b.checkedAt ?? 0) - (a.checkedAt ?? 0),
    );
    return newest && { ...newest, checkedAt: Math.max(...known.map(({ checkedAt = 0 }) => checkedAt)) };
  }
}

/** A list that depends on the key, such as OpenRouter's: nobody but the account may see or store it. */
class PersonalCatalog implements Catalog {
  readonly #base: Provider;
  readonly #alias: Alias;
  readonly #general: readonly AnyModel[];
  #own: readonly AnyModel[] = [];

  constructor(base: Provider, alias: Alias) {
    this.#base = base;
    this.#alias = alias;
    this.#general = modelsOf(base);
  }

  get models(): readonly AnyModel[] {
    return this.#own.length ? this.#own : this.#general;
  }

  async refresh(context: RefreshModelsContext): Promise<void> {
    const { stored, publish, allowNetwork, signal } = context;
    const restore = (): void => {
      this.#own = storedCatalog(stored, this.#alias.id)?.models ?? [];
    };
    if (!(await publish({ update: restore })) || !allowNetwork || signal.aborted) return;
    await this.#base.refreshModels?.({
      ...context,
      stored: undefined,
      // Not the base's own update, which every account would see.
      publish: async ({ persist }) => {
        if (!persist) return !signal.aborted;
        const entry = { ...persist, models: persist.models.map((model) => this.#alias.own(model)) };
        const update = (): void => {
          this.#own = entry.models;
        };
        return publish({ persist: entry, update });
      },
    });
  }
}

export class Catalogs {
  readonly #store: JsonFile;
  readonly #siblings: (base: string) => readonly string[];
  readonly #shared = new Map<string, SharedCatalog>();

  constructor(agentDir: string, siblings: (base: string) => readonly string[]) {
    this.#store = new JsonFile(join(agentDir, "models-store.json"));
    this.#siblings = siblings;
  }

  async open(base: Provider, alias: Alias): Promise<Catalog> {
    // "configured" is Pi's mark of a catalog that is the same for every key.
    if (base.refreshModelsAuth !== "configured") return new PersonalCatalog(base, alias);
    let shared = this.#shared.get(base.id);
    if (!shared) {
      shared = new SharedCatalog(base, () => [base.id, ...this.#siblings(base.id)].map((id) => this.#store.read()[id]));
      this.#shared.set(base.id, shared);
    }
    await shared.restore();
    return shared;
  }
}
