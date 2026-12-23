import { SettingsManager, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { isRecord, type JsonRecord } from "../json.ts";

type Storage = Parameters<typeof SettingsManager.fromStorage>[0];

/** The fields Pi's own setters use; there is no public way to drop a single nested entry. */
interface Internals {
  storage?: Storage;
  globalSettings?: JsonRecord;
  markModified?(field: string, nested?: string): void;
  save?(): void;
}

/**
 * Pi replaces changed arrays whole, so a write from an older copy would undo what another session changed. This manager
 * refuses such a write inside Pi's own lock.
 */
export function guardedSettings(ctx: ExtensionCommandContext, agentDir: string): SettingsManager {
  const options = { projectTrusted: ctx.isProjectTrusted() };
  const settings = SettingsManager.create(ctx.cwd, agentDir, options);
  const { storage } = settings as unknown as Internals;
  if (typeof storage?.withLock !== "function" || typeof SettingsManager.fromStorage !== "function") return settings;
  const seen = new Map<string, string | undefined>();
  return SettingsManager.fromStorage(
    {
      withLock(scope, apply) {
        storage.withLock(scope, (current) => {
          const next = apply(current);
          if (next !== undefined && current !== seen.get(scope))
            throw new Error("Settings changed in another session; retry the command.");
          seen.set(scope, next ?? current);
          return next;
        });
      },
    },
    options,
  );
}

/** Pi queues its writes; one it could not make is an error here, never a silent success. */
export async function persist(settings: Pick<SettingsManager, "flush" | "drainErrors">): Promise<void> {
  await settings.flush();
  const errors = settings.drainErrors();
  if (errors.length)
    throw new Error(`settings.json was not updated: ${errors.map(({ error }) => error.message).join("; ")}`);
}

/**
 * Drops entries of a nested object in the global settings, such as `compaction.modelOverrides`. False when this Pi
 * does not have the fields its own setters write through; nothing changed then.
 */
export function dropGlobalEntries(
  settings: object,
  path: readonly [string, string?],
  names: readonly string[],
): boolean {
  if (!names.length) return true;
  const internals = settings as Internals;
  const [field, nested] = path;
  const parent = nested ? internals.globalSettings?.[field] : internals.globalSettings;
  const name = nested ?? field;
  const entries = isRecord(parent) ? parent[name] : undefined;
  if (!isRecord(parent) || !isRecord(entries) || !internals.markModified || !internals.save) return false;
  const kept = Object.fromEntries(Object.entries(entries).filter(([key]) => !names.includes(key)));
  if (nested) {
    parent[name] = Object.keys(kept).length ? kept : undefined;
    internals.markModified(field, nested);
  } else {
    for (const key of names) {
      delete entries[key];
      internals.markModified(field, key);
    }
  }
  internals.save();
  return true;
}
