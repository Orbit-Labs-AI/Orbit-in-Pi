import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { JobQueue } from "../kit/process-state.ts";
import { errorMessage } from "../kit/text.ts";

export type Registrar = Pick<ExtensionAPI, "registerProvider" | "unregisterProvider">;

export interface Registration {
  readonly id: string;
  readonly title: string;
  /** All that the registration depends on. */
  readonly signature: string;
  register(pi: Registrar): void;
}

/** The providers one feature registered. Pi rebuilds its model list for each, so only what changed is registered. */
class ProviderSet {
  readonly #pi: Registrar;
  readonly #registered = new Map<string, string>();

  constructor(pi: Registrar) {
    this.#pi = pi;
  }

  get size(): number {
    return this.#registered.size;
  }

  matches(wanted: readonly Registration[]): boolean {
    return wanted.length === this.size && wanted.every(({ id, signature }) => this.#registered.get(id) === signature);
  }

  /** Returns what could not be registered. */
  apply(wanted: readonly Registration[]): string[] {
    const ids = new Set(wanted.map(({ id }) => id));
    for (const id of this.#registered.keys()) {
      if (ids.has(id)) continue;
      this.#pi.unregisterProvider(id);
      this.#registered.delete(id);
    }
    return wanted.flatMap((item) => {
      if (this.#registered.get(item.id) === item.signature) return [];
      try {
        item.register(this.#pi);
        this.#registered.set(item.id, item.signature);
        return [];
      } catch (error) {
        return [`${item.title} could not be registered: ${errorMessage(error)}`];
      }
    });
  }
}

interface FeatureNames {
  readonly title: string;
  readonly standalone: string;
}

/** A part of the package that gives Pi providers, unless the standalone extension it replaces still does. */
export abstract class ProviderFeature {
  protected abstract readonly ids: readonly string[];
  protected abstract readonly enabled: boolean;
  readonly #names: FeatureNames;
  readonly #standalone: string;
  readonly #providers: ProviderSet;
  readonly #queue = new JobQueue();
  #problems: readonly string[] = [];
  #disposed = false;

  constructor(pi: Registrar, agentDir: string, names: FeatureNames) {
    this.#names = names;
    this.#standalone = join(agentDir, "extensions", names.standalone);
    this.#providers = new ProviderSet(pi);
  }

  /** Undefined leaves the current registrations in place. */
  protected abstract wanted(): readonly Registration[] | Promise<readonly Registration[] | undefined>;

  get problems(): readonly string[] {
    return this.#problems;
  }

  /** The providers whose settings and sign-ins go with the package: none that the standalone extension still uses. */
  get owned(): readonly string[] {
    return existsSync(this.#standalone) ? [] : this.ids;
  }

  protected get active(): boolean {
    return !this.#disposed && this.#providers.size > 0;
  }

  protected unchanged(wanted: readonly Registration[]): boolean {
    return this.#providers.matches(wanted);
  }

  /** Makes Pi's providers match the settings and sign-ins as they are now. */
  apply(): Promise<void> {
    return this.#queue.run(async () => {
      const { title } = this.#names;
      try {
        const replaced = this.enabled && existsSync(this.#standalone);
        const wanted = this.enabled && !replaced && !this.#disposed ? await this.wanted() : [];
        if (this.#disposed || !wanted) return;
        const problems = this.#providers.apply(wanted);
        this.#problems = replaced
          ? [`${this.#standalone} registers ${title} itself: delete it and run /reload to let Pi Models do it.`]
          : problems;
      } catch (error) {
        this.#problems = [`${title} could not be registered: ${errorMessage(error)}`];
      }
    });
  }

  dispose(): void {
    this.#disposed = true;
  }

  /** For a reload: Pi keeps the providers, and an account deleted from config.json would stay in /login until it exits. */
  withdraw(): void {
    this.dispose();
    this.#providers.apply([]);
  }
}
