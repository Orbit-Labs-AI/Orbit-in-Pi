import { join } from "node:path";
import { editJsonFile, HOST_JSON_BYTES, readJsonRecord, type JsonRecord } from "../kit/json.ts";
import { asRecord, trimmedString } from "../values.ts";
import { agyAppDataDir } from "./files.ts";
import { isEffort, type AgyEffort } from "./types.ts";

export type Role = "planner" | "executor";

export interface RoleModel {
  readonly model: string;
  readonly effort?: AgyEffort;
}

/** AGY writes a role as one slug, such as `gemini-4-carbon-high`. */
function splitSlug(raw: unknown): RoleModel | undefined {
  const slug = trimmedString(raw);
  if (!slug) return undefined;
  const [, model, effort] = /^(.+)-([a-z]+)$/i.exec(slug) ?? [];
  const level = effort?.toLowerCase();
  return model && isEffort(level) ? { model, effort: level } : { model: slug };
}

/** The settings.json of agy itself. Only the Orchestrator's models are ever changed in it. */
export class AgyOwnSettings {
  readonly #file: string;

  constructor(appDataDir: string = agyAppDataDir()) {
    this.#file = join(appDataDir, "settings.json");
  }

  /** AGY then asks for no permission at all, whatever its mode is. */
  get alwaysProceeds(): boolean {
    return trimmedString(this.#read().toolPermission)?.toLowerCase() === "always-proceed";
  }

  get permissionWarning(): string | undefined {
    return this.alwaysProceeds
      ? `AGY settings (~/.gemini/antigravity-cli/settings.json) has "toolPermission": "always-proceed", which suppresses AGY permission prompts even in mode "default". Remove or change it in AGY /config to receive prompts.`
      : undefined;
  }

  get hasOrchestrator(): boolean {
    return Object.keys(asRecord(this.#read().orchestrator)).length > 0;
  }

  role(role: Role): RoleModel | undefined {
    return splitSlug(asRecord(this.#read().orchestrator)[role]);
  }

  /** A new model loses the effort of the last. Throws, and writes nothing, when the file does not parse. */
  setRole(role: Role, slug: string, effort?: AgyEffort): RoleModel | undefined {
    editJsonFile(
      this.#file,
      (settings = {}) => {
        const orchestrator = asRecord(settings.orchestrator);
        const current = splitSlug(orchestrator[role]);
        const chosen = splitSlug(slug) ?? current;
        if (!chosen) return undefined;
        const kept = chosen.model === current?.model ? current.effort : undefined;
        const level = effort ?? chosen.effort ?? kept;
        const next = level ? `${chosen.model}-${level}` : chosen.model;
        return { ...settings, orchestrator: { ...orchestrator, [role]: next } };
      },
      HOST_JSON_BYTES,
    );
    return this.role(role);
  }

  #read(): JsonRecord {
    return readJsonRecord(this.#file, HOST_JSON_BYTES);
  }
}
