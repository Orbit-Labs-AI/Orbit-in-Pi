import { readdirSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { agyBrainDir } from "../agy/files.ts";
import { choose } from "../dialogs/choice.ts";
import { PROVIDER_ID } from "../identity.ts";
import { UsageError } from "../kit/command/hub.ts";
import { formatBytes } from "../kit/text.ts";
import type { CommandCall } from "./call.ts";

/** AGY keeps what it made and what the user gave it in folders of their own. */
const FOLDERS = { "": "conversation", ".tempmediaStorage": "generated", ".user_uploaded": "uploaded" } as const;
const MAX_DEPTH = 2;

interface Artifact {
  readonly name: string;
  readonly path: string;
  readonly kind: string;
  /** Whose conversation it is from, such as `swarm:worker`. */
  readonly source: string;
  readonly bytes: number;
  readonly modifiedMs: number;
}

function entriesOf(folder: string): Dirent[] {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** The files below a folder. Links are left out: one could lead anywhere. */
function filesIn(folder: string, depth = 0): string[] {
  return entriesOf(folder).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name.endsWith(".metadata.json")) return [];
    if (entry.isFile()) return [entry.name];
    if (!entry.isDirectory() || depth >= MAX_DEPTH) return [];
    return filesIn(join(folder, entry.name), depth + 1).map((name) => join(entry.name, name));
  });
}

function artifactsIn(folder: string, source: string): Artifact[] {
  return Object.entries(FOLDERS).flatMap(([sub, kind]) =>
    filesIn(join(folder, sub)).flatMap((name) => {
      const path = join(folder, sub, name);
      const stat = statSync(path, { throwIfNoEntry: false });
      return stat ? [{ name, path, kind, source, bytes: stat.size, modifiedMs: stat.mtimeMs }] : [];
    }),
  );
}

/** The conversations of the session, those of a Swarm's members too, each once. */
function sources(call: CommandCall): Map<string, string> {
  const { binding, runtime, piSessionId } = call;
  const swarms = [binding?.activeSwarmConvId, binding?.lastSwarmConvId].flatMap((id) => id ?? []);
  const reader = runtime.telemetry.for(binding?.accountId);
  const named = [
    [binding?.strictSessionId, "strict"],
    [binding?.orchSessionId, "orch"],
    [runtime.pool.activeTurn(piSessionId)?.sessionId, "active"],
    ...swarms.flatMap((id) => [
      [id, "swarm"],
      ...(reader.readSwarmStatus(id)?.members ?? []).map(({ conversationId, name }) => [
        conversationId,
        `swarm:${name}`,
      ]),
    ]),
  ];
  const found = new Map<string, string>();
  for (const [id, source] of named) if (id && source && !found.has(id)) found.set(id, source);
  return found;
}

export async function artifact(call: CommandCall): Promise<void> {
  const { runtime, ctx, text, binding } = call;
  if (text) {
    call.say(await runtime.panes.file(text, ctx));
    return;
  }
  const folder = runtime.accounts.active(binding?.accountId ?? ctx.model?.provider ?? PROVIDER_ID)?.appDataDir;
  const found = [...sources(call)]
    .flatMap(([id, source]) => (folder ? artifactsIn(agyBrainDir(id, folder), source) : []))
    .sort((a, b) => b.modifiedMs - a.modifiedMs);
  if (!found.length)
    throw new UsageError("AGY has written no files in this Pi session. /agy artifact <path> opens any file.");
  if (ctx.mode !== "tui") {
    const lines = found.map(({ name, source, kind, path }) => `  ${name} (${source}, ${kind}): ${path}`);
    call.say([`AGY Artifacts (${found.length}):`, ...lines].join("\n"));
    return;
  }
  const labelOf = ({ name, source, kind, bytes }: Artifact): string =>
    `${name} [${source} · ${kind}, ${formatBytes(bytes)}]`;
  const chosen = await choose(ctx, "Open AGY Artifact", found, labelOf);
  if (chosen) call.say(await runtime.panes.file(chosen.path, ctx));
}
