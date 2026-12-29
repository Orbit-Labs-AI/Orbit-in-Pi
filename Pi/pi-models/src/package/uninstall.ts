import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { editJsonFile, HOST_JSON_BYTES, isRecord, readJsonFile, type JsonRecord } from "../kit/json.ts";
import type { UninstallPlan } from "../kit/lifecycle/uninstall.ts";
import { dataDirectory } from "../kit/package.ts";
import { processState } from "../kit/process-state.ts";
import type { SessionUi } from "../kit/session-ui.ts";
import { errorMessage } from "../kit/text.ts";
import type { PackageParts } from "./parts.ts";

interface Asked {
  before: boolean;
}

const isAsked = (value: unknown): value is Asked => isRecord(value) && typeof value.before === "boolean";

/** Asks once, since the flag stays set for the whole process; false when an earlier session was asked. */
export function askToUninstall(ctx: ExtensionContext, parts: PackageParts, ui: SessionUi): boolean {
  const asked = processState("orbit.pi-models.uninstall-asked", () => ({ before: false }), isAsked);
  if (asked.before) return false;
  asked.before = true;
  // An event's context cannot reload Pi, so the core says to restart it.
  parts.lifecycle
    .uninstall(ctx as ExtensionCommandContext, () => planFor(parts))
    .catch((error: unknown) => {
      // Nobody was asked if Pi replaced the session meanwhile.
      asked.before = false;
      ui.notify(`Pi Models could not be uninstalled: ${errorMessage(error)}`, "error");
    });
  return true;
}

function planFor({ lifecycle, settings, features }: PackageParts): UninstallPlan {
  const { agentDir, identity } = lifecycle;
  const owned = () => features.flatMap((feature) => feature.owned);
  const ids = owned();
  const signIns = () => {
    const auth = readJsonFile(join(agentDir, "auth.json"), HOST_JSON_BYTES);
    if (auth.state === "unreadable") return auth.state;
    return ids.map((id) => (auth.state === "read" ? auth.value[id] : undefined));
  };
  const approved = () => [owned(), signIns(), readJsonFile(settings.file)];
  const before = approved();
  const { steps, notes, verify } = cleanModelsJson(join(agentDir, "models.json"), ids);
  return {
    paths: [dataDirectory(agentDir, identity)],
    steps,
    notes: [
      "Pi's model cache (models-store.json) may keep the accounts' catalogs; Pi ignores them without the accounts.",
      ...notes,
    ],
    providerPrefixes: ids.map((id) => `${id}/`),
    signIns: ids,
    stop: async () => {
      if (!isDeepStrictEqual(before, approved())) throw new Error("Accounts or settings changed; retry the uninstall");
      verify();
      for (const feature of features) feature.withdraw();
    },
    freeze: () => settings.freeze(),
  };
}

/** Without the package, Pi reports its providers in models.json as errors. A file with comments would lose them here. */
function cleanModelsJson(file: string, ids: readonly string[]) {
  const read = () => readJsonFile(file, HOST_JSON_BYTES);
  const initial = read();
  if (initial.state === "unreadable") {
    const note = `models.json stays as it is because ${initial.reason}. If it names ${ids.join(", ")}, remove them yourself.`;
    return { steps: [], notes: [note], verify: () => {} };
  }
  const affected = (record?: JsonRecord) => {
    const providers = isRecord(record?.providers) ? record.providers : {};
    return Object.fromEntries(ids.filter((id) => Object.hasOwn(providers, id)).map((id) => [id, providers[id]]));
  };
  const selected = affected(initial.state === "read" ? initial.value : undefined);
  const named = Object.keys(selected);
  const check = (record?: JsonRecord): void => {
    if (!isDeepStrictEqual(selected, affected(record)))
      throw new Error("Account providers in models.json changed; retry the uninstall");
  };
  const verify = (): void => {
    const current = read();
    if (current.state === "unreadable") throw new Error("Cannot verify models.json; retry the uninstall");
    check(current.state === "read" ? current.value : undefined);
  };
  const run = () =>
    editJsonFile(
      file,
      (now) => {
        check(now);
        if (!now || !isRecord(now.providers)) return;
        for (const id of named) delete now.providers[id];
        return now;
      },
      HOST_JSON_BYTES,
    );
  return {
    steps: named.length ? [{ label: `Remove ${named.join(", ")} from models.json`, run }] : [],
    notes: [],
    verify,
  };
}
