import type { Role } from "../agy/settings.ts";
import type { ModelCatalogEntry } from "./types.ts";

interface OrchestratorChoices {
  /** The models each role can run on, the best suited first. */
  readonly models: Readonly<Record<Role, readonly string[]>>;
  /** `/agy orchestrator <name>` and the model it switches to. */
  readonly presets: ReadonlyMap<string, string>;
}

const SUITED: Readonly<Record<Role, readonly string[]>> = {
  planner: ["neon", "carbon", "opus", "sonnet", "helium", "hydrogen"],
  executor: ["helium", "hydrogen", "neon", "flash", "sonnet", "carbon", "opus"],
};

function bySuitability(ids: readonly string[], order: readonly string[]): string[] {
  const rank = (id: string): number => {
    const at = order.findIndex((family) => id.includes(family));
    return at < 0 ? order.length : at;
  };
  return [...ids].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function orchestratorChoices(catalog: readonly ModelCatalogEntry[]): OrchestratorChoices {
  const [presets, models] = [true, false].map((wanted) =>
    catalog.filter(({ isOrchestrator }) => isOrchestrator === wanted).map(({ id }) => id),
  ) as [string[], string[]];
  return {
    models: { planner: bySuitability(models, SUITED.planner), executor: bySuitability(models, SUITED.executor) },
    // AGY's plain id runs on Carbon.
    presets: new Map(presets.map((id) => [id.replace(/^gemini-pro-orchestrator-?/, "") || "carbon", id])),
  };
}
