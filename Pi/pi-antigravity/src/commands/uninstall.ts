import { lstatSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { isAccountId } from "../accounts/account.ts";
import { homeRemoval } from "../accounts/home.ts";
import { AgyOwnSettings } from "../agy/settings.ts";
import { PROVIDER_ID } from "../identity.ts";
import { confirmChange } from "../kit/lifecycle/interaction.ts";
import type { UninstallPlan } from "../kit/lifecycle/uninstall.ts";
import type { Plugin } from "../plugin.ts";
import { freezeStateWrites } from "../state/files.ts";
import { accountsDir, antigravityDir } from "../state/paths.ts";

function namesIn(folder: string): string[] {
  const info = lstatSync(folder, { throwIfNoEntry: false });
  if (!info) return [];
  if (!info.isDirectory()) throw new Error(`${folder} is not a directory.`);
  return readdirSync(folder);
}

function removeEmpty(folder: string): void {
  try {
    rmdirSync(folder);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

const remove = (path: string): void => rmSync(path, { recursive: true, force: true, maxRetries: 2 });

/**
 * What /agy uninstall deletes. The homes of the accounts hold a Google sign-in and conversations, so they go only after a
 * question of their own.
 */
export function uninstallPlan(plugin: Plugin, ctx: ExtensionCommandContext): UninstallPlan {
  const { accounts, providers, settings } = plugin;
  const [data, homes] = [antigravityDir(), accountsDir()];
  const kept = namesIn(homes)
    .filter(isAccountId)
    .flatMap((name) => {
      const discard = homeRemoval(join(homes, name));
      return discard ? [{ name, discard }] : [];
    });
  const inside = (): string[] => namesIn(data).flatMap((name) => (name === basename(homes) ? [] : [join(data, name)]));
  const names = kept.map(({ name }) => name).join(", ");
  return {
    notes: new AgyOwnSettings().hasOrchestrator
      ? [
          "AGY's own settings.json keeps its orchestrator planner and executor (set in AGY or with /agy orchestrator): they are AGY's settings and stay.",
        ]
      : [],
    paths: inside(),
    providerPrefixes: [...accounts.ids, PROVIDER_ID].map((id) => `${id}/`),
    signIns: accounts.ids,
    stop: async () => {
      await plugin.stop();
      providers.unregister();
    },
    freeze: () => {
      freezeStateWrites();
      settings.freeze();
    },
    steps: [
      {
        // A model list or a binding can be written while the question stands.
        label: `Delete what is left in ${data} outside the accounts`,
        run: () => inside().forEach(remove),
      },
      ...(kept.length
        ? [
            {
              label: `Ask before deleting the homes of ${kept.length} added account(s) (${names}): their AGY sign-in and conversations`,
              run: async () => {
                const isAgreed = await confirmChange(
                  ctx,
                  "Delete the added Antigravity accounts too?",
                  `${names}: their AGY sign-in and conversations in ${homes} are deleted for good. Choose No to keep them.`,
                );
                if (isAgreed) for (const { discard } of kept) discard();
              },
            },
          ]
        : []),
      {
        label: `Delete ${data} when no account is left in it`,
        run: () => {
          const remaining = namesIn(homes);
          if (remaining.length === 1 && remaining[0] === ".DS_Store") rmSync(join(homes, ".DS_Store"), { force: true });
          removeEmpty(homes);
          removeEmpty(data);
        },
      },
    ],
  };
}
