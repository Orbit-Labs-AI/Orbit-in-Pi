import { join } from "node:path";
import type { AnyModel, ModelsStoreEntry, Provider, RefreshModelsContext } from "@earendil-works/pi-ai";
import { JsonFile } from "../host/json-file.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";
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

function newestFirst(a: ModelsStoreEntry, b: ModelsStoreEntry): number {
  return (b.lastModified ?? 0) - (a.lastModified ?? 0) || (b.checkedAt ?? 0) - (a.checkedAt ?? 0);
}

/**
 * The pi.dev catalog of a built-in provider. Pi keeps it fresh only while that provider is signed in, so its accounts do:
 * with one request for all of them, from the newest copy any slot of models-store.json holds.
 */
class SharedCatalog implements Catalog {
  readonly #base: Provider;
  readonly #stored: (store?: Readonly<JsonRecord>) => readonly unknown[];
  readonly #request = new SharedRequest();
  #models: readonly AnyModel[];
  #latest: ModelsStoreEntry | undefined;

  constructor(base: Provider, stored: (store?: Readonly<JsonRecord>) => readonly unknown[]) {
    this.#base = base;
    this.#stored = stored;
    this.#models = modelsOf(base);
  }

  get models(): readonly AnyModel[] {
    return this.#models;
  }

  async restore(store: Readonly<JsonRecord>): Promise<void> {
    // No host refresh exists at registration time. Only already persisted data may be installed here.
    await this.#run({
      stored: this.#newest(undefined, store),
      allowNetwork: false,
      signal: new AbortController().signal,
      publish: async ({ update }) => {
        update?.();
        return true;
      },
    });
  }

  async refresh(context: RefreshModelsContext): Promise<void> {
    if (context.signal.aborted) return;
    if (!context.allowNetwork) return this.#run({ ...context, stored: this.#newest(context.stored) });
    await this.#request.join(context, (shared) =>
      this.#run({ ...shared, allowNetwork: true, stored: this.#newest(context.stored), force: context.force }),
    );
  }

  async #run(context: RefreshModelsContext): Promise<void> {
    const { stored, signal, publish } = context;
    if (signal.aborted || (!context.allowNetwork && !this.#needsRestore(stored))) return;
    await this.#base.refreshModels?.({
      ...context,
      publish: async ({ persist, update }) => {
        if (signal.aborted) return false;
        // Pi's configured providers first offer the stored overlay, then the network publication.
        if (!persist && !this.#needsRestore(stored)) return true;
        return publish({
          persist,
          update: () => {
            if (signal.aborted || (!persist && !this.#needsRestore(stored))) return;
            if (update) {
              update();
              this.#models = modelsOf(this.#base);
            }
            this.#latest = persist ?? stored;
          },
        });
      },
    });
  }

  #needsRestore(stored?: ModelsStoreEntry): boolean {
    return !!stored && (!this.#latest || newestFirst(stored, this.#latest) < 0);
  }

  /** A check of any copy counts for all. */
  #newest(stored?: ModelsStoreEntry, store?: Readonly<JsonRecord>): ModelsStoreEntry | undefined {
    const known = [...this.#stored(store), stored, this.#latest].flatMap(
      (copy) => storedCatalog(copy, this.#base.id) ?? [],
    );
    const [newest] = known.sort(newestFirst);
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
      const models = storedCatalog(stored, this.#alias.id)?.models ?? [];
      // Before Pi split the two OpenRouter image APIs, openrouter-images meant chat completions.
      this.#own =
        this.#base.id === "openrouter" && !models.some((model) => model.api === "openrouter-chat-images")
          ? models.map((model) =>
              model.api === "openrouter-images" ? { ...model, api: "openrouter-chat-images" } : model,
            )
          : models;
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

  async restore(): Promise<void> {
    if (!this.#shared.size) return;
    const store = this.#store.read();
    await Promise.all(
      [...this.#shared].map(([base, catalog]) => this.#siblings(base).length && catalog.restore(store)),
    );
  }

  open(base: Provider, alias: Alias): Catalog {
    // "configured" is Pi's mark of a catalog that is the same for every key.
    if (base.refreshModelsAuth !== "configured") return new PersonalCatalog(base, alias);
    let shared = this.#shared.get(base.id);
    if (!shared) {
      shared = new SharedCatalog(base, (store = this.#store.read()) =>
        [base.id, ...this.#siblings(base.id)].map((id) => store[id]),
      );
      this.#shared.set(base.id, shared);
    }
    return shared;
  }
}
