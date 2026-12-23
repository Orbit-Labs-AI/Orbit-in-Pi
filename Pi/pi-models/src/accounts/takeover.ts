import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { editJsonFile, isRecord, readJsonFile, readJsonRecord, type JsonRecord } from "../kit/json.ts";
import { errorMessage, plural } from "../kit/text.ts";
import type { Settings } from "../settings.ts";
import type { AccountBook } from "./account-book.ts";
import { parseAccounts, type AccountSet } from "./channel.ts";

/** Where accounts were kept before Pi Models. */
interface Origin {
  readonly file: string;
  /** Returns a note for the user when it brought accounts. */
  take(book: AccountBook, settings: Settings): string | undefined;
}

/** Pi Metrics up to 0.0.19. Its accounts are saved here before they leave there, so that a failure loses none. */
class PiMetrics implements Origin {
  readonly file: string;

  constructor(agentDir: string) {
    this.file = join(agentDir, "pi-metrics", "config.json");
  }

  take(book: AccountBook, settings: Settings): string | undefined {
    // Most starts find nothing, and then nothing is locked or written.
    if (!hasAccounts(readJsonRecord(this.file).accounts)) return undefined;
    let note: string | undefined;
    editJsonFile(this.file, (current) => {
      if (current?.schema !== undefined && current.schema !== 1) return;
      const { accounts: section, ...others } = current ?? {};
      if (!isRecord(section) || !hasAccounts(section)) return undefined;
      note = this.#bring(section, book, settings);
      const { channels: _channels, labels: _labels, ...kept } = section;
      return { ...others, ...(Object.keys(kept).length ? { accounts: kept } : {}) };
    });
    return note;
  }

  #bring(section: JsonRecord, book: AccountBook, settings: Settings): string {
    const { accounts, warnings } = parseAccounts(section);
    if (warnings.length) throw new Error(warnings.join(" "));
    if (
      (section.channels !== undefined && !Array.isArray(section.channels)) ||
      (section.labels !== undefined &&
        (!isRecord(section.labels) || Object.keys(section.labels).length !== Object.keys(accounts.labels).length))
    )
      throw new Error("Invalid channel or label in Pi Metrics; the original was kept.");
    const first = !book.accounts.channels.length;
    book.add(accounts);
    const saved = readJsonFile(settings.file);
    const destination = parseAccounts(saved.state === "read" ? saved.value.accounts : undefined).accounts;
    const copied = new Set(destination.channels.map((channel) => channel.id));
    if (
      !accounts.channels.every((channel) => copied.has(channel.id)) ||
      !Object.keys(accounts.labels).every((id) => Object.hasOwn(destination.labels, id))
    )
      throw new Error("Pi Models did not save every account; the original was kept.");
    const off = section.enabled === false;
    if (off && first) settings.set("accounts.enabled", false);
    const labels = Object.keys(accounts.labels).length;
    const moved = [
      plural(accounts.channels.length, "account channel"),
      ...(labels ? [plural(labels, "/login name")] : []),
    ];
    return [
      `Moved ${moved.join(" and ")} from Pi Metrics settings to Pi Models; /login lists them.`,
      ...(off && first
        ? [
            "They stay off, as they were in Pi Metrics: set accounts.enabled to true in pi-models/config.json to register them.",
          ]
        : []),
    ].join(" ");
  }
}

function hasAccounts(section: unknown): boolean {
  const { channels, labels } = parseAccounts(section).accounts;
  return channels.length > 0 || Object.keys(labels).length > 0;
}

/** The CHANNELS and OTHER_BUILTIN_NAMES tables of the standalone model-accounts.ts. */
export function parseStandalone(source: string): AccountSet {
  const entry = /\{\s*id:\s*"([^"]+)",\s*base:\s*"([^"]+)",\s*auth:\s*"(oauth|api_key)",\s*account:\s*"([^"]*)"\s*\}/g;
  const channels = [...source.matchAll(entry)].map(([, id, base, auth, account]) => ({ id, base, auth, account }));
  const names = /OTHER_BUILTIN_NAMES[^{]*\{([\s\S]*?)\};/.exec(source)?.[1] ?? "";
  const labels = [...names.matchAll(/"?([\w-]+)"?\s*:\s*"([^"]*)"/g)].map(([, id, name]) => [id, name]);
  return parseAccounts({ channels, labels: Object.fromEntries(labels) }).accounts;
}

/** It goes on registering its accounts itself, so they are copied: deleting the file moves them here. */
class Standalone implements Origin {
  readonly file: string;

  constructor(agentDir: string) {
    this.file = join(agentDir, "extensions", "model-accounts.ts");
  }

  take(book: AccountBook): string | undefined {
    const accounts = parseStandalone(readFileSync(this.file, "utf8"));
    const before = book.accounts.channels.length;
    if (!accounts.channels.length || !book.add(accounts)) return undefined;
    const added = plural(book.accounts.channels.length - before, "account channel");
    return `Copied ${added} from ${this.file}. Delete that file and run /reload to let Pi Models register them.`;
  }
}

export function takeOverAccounts(agentDir: string, book: AccountBook, settings: Settings): string[] {
  return [new PiMetrics(agentDir), new Standalone(agentDir)].flatMap((origin) => {
    if (!existsSync(origin.file)) return [];
    try {
      return origin.take(book, settings) ?? [];
    } catch (error) {
      return [`Could not take over the account channels of ${origin.file}: ${errorMessage(error)}`];
    }
  });
}
