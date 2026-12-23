import {
  resolveModelScopeWithDiagnostics,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../text.ts";
import { dropGlobalEntries, persist } from "./pi-settings.ts";

interface ModelRef {
  readonly provider: string;
  readonly id: string;
}

const refOf = ({ provider, id }: ModelRef): string => `${provider}/${id}`;

export class ProviderModels {
  readonly #prefixes: readonly string[];

  constructor(prefixes: readonly string[]) {
    this.#prefixes = prefixes;
  }

  has(reference: string): boolean {
    return this.#prefixes.some((prefix) => reference.startsWith(prefix));
  }
}

export async function fallbackModel(
  available: readonly ModelRef[],
  scoped: readonly string[] | undefined,
  removed: ProviderModels,
): Promise<ModelRef | undefined> {
  const usable = available.filter((model) => !removed.has(refOf(model)));
  // Pi's public resolver takes a runtime but only asks it for the available models.
  const runtime = { getAvailable: async () => usable } as unknown as Parameters<
    typeof resolveModelScopeWithDiagnostics
  >[1];
  for (const pattern of scoped ?? []) {
    try {
      const { scopedModels } = await resolveModelScopeWithDiagnostics([pattern], runtime);
      const hit = scopedModels[0]?.model;
      if (hit) return { provider: hit.provider, id: hit.id };
    } catch {
      // A bad pattern need not block the rest of cleanup.
    }
  }
  return undefined;
}

type ModelSettings = Pick<
  SettingsManager,
  "getGlobalSettings" | "getProjectSettings" | "setEnabledModels" | "setDefaultModelAndProvider"
> &
  Partial<Pick<SettingsManager, "removeModelThinkingLevel">>;

/** Takes the models out of the user's global settings. A project's own settings are only counted: they are the project's. */
export function removeReferences(
  settings: ModelSettings,
  removed: ProviderModels,
  fallback?: ModelRef,
): {
  removed: number;
  inProject: number;
  defaultModel?: { from: string; to?: string };
} {
  const global = settings.getGlobalSettings();
  const kept = global.enabledModels?.filter((pattern) => !removed.has(pattern));
  const dropped = (global.enabledModels?.length ?? 0) - (kept?.length ?? 0);
  if (dropped) settings.setEnabledModels(kept?.length ? kept : undefined);
  for (const key of Object.keys(global.modelThinkingLevels ?? {})) {
    const slash = key.indexOf("/");
    if (slash > 0 && removed.has(key)) settings.removeModelThinkingLevel?.(key.slice(0, slash), key.slice(slash + 1));
  }
  const project = settings.getProjectSettings();
  const inProject =
    (project.enabledModels ?? []).filter((pattern) => removed.has(pattern)).length +
    Number(Boolean(project.defaultProvider) && removed.has(`${project.defaultProvider}/`));
  const from = `${global.defaultProvider ?? ""}/${global.defaultModel ?? ""}`;
  if (!global.defaultProvider || !removed.has(from)) return { removed: dropped, inProject };
  if (fallback) settings.setDefaultModelAndProvider(fallback.provider, fallback.id);
  return { removed: dropped, inProject, defaultModel: { from, ...(fallback ? { to: refOf(fallback) } : {}) } };
}

function usableModels(ctx: ExtensionCommandContext): ModelRef[] {
  try {
    return ctx.modelRegistry.getAvailable();
  } catch {
    return [];
  }
}

export async function forgetModels(
  ctx: ExtensionCommandContext,
  settings: SettingsManager,
  removed: ProviderModels,
): Promise<{ problems: string[]; notes: string[] }> {
  const notes: string[] = [];
  try {
    const { enabledModels, compaction } = settings.getGlobalSettings();
    const overrides = Object.keys(compaction?.modelOverrides ?? {}).filter((key) => removed.has(key));
    const { inProject, defaultModel } = removeReferences(
      settings,
      removed,
      await fallbackModel(usableModels(ctx), enabledModels, removed),
    );
    const cleared = dropGlobalEntries(settings, ["compaction", "modelOverrides"], overrides);
    await persist(settings);
    if (defaultModel?.to) notes.push(`The default model moved from ${defaultModel.from} to ${defaultModel.to}.`);
    else if (defaultModel) notes.push(`The default model ${defaultModel.from} is gone: choose another with /model.`);
    if (inProject) notes.push(`This project's .pi/settings.json still names ${inProject} of these models.`);
    if (!cleared)
      notes.push(`settings.json compaction.modelOverrides still names ${overrides.join(", ")}; they no longer apply.`);
    return { problems: [], notes };
  } catch (error) {
    return { problems: [`Could not update settings.json: ${errorMessage(error)}.`], notes };
  }
}

/** A reload keeps the session's model, so a session on a removed one moves to the default model. */
export async function leaveRemovedModel(
  ctx: ExtensionCommandContext,
  settings: SettingsManager,
  removed: ProviderModels,
  setModel?: ExtensionAPI["setModel"],
): Promise<string | undefined> {
  const current = ctx.model && refOf(ctx.model);
  if (!current || !removed.has(current)) return undefined;
  const { defaultProvider = "", defaultModel = "" } = settings.getGlobalSettings();
  const usable = !removed.has(`${defaultProvider}/${defaultModel}`);
  try {
    const target = usable ? ctx.modelRegistry.find(defaultProvider, defaultModel) : undefined;
    if (target && (await setModel?.(target))) return `This session now uses ${refOf(target)}.`;
  } catch {
    // The user chooses, as when there is no default.
  }
  return `This session's model ${current} is gone: choose another with /model.`;
}
