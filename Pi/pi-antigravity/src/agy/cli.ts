import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import { compareVersions } from "../kit/lifecycle/versions.ts";
import { findProgram } from "../kit/programs.ts";
import type { SettingsReader } from "../settings.ts";
import { runProgram, type RunOptions } from "../system/processes.ts";

const VERSION = /\b(\d+\.\d+\.\d+)\b/;

const locateExecutable = (binary: string): string | undefined =>
  /[\\/]/.test(binary) ? resolve(binary) : findProgram(binary);

/** `agy update` replaces the file in place, so processes started before it have another fingerprint. */
function agyBinaryFingerprint(binary: string): string {
  const located = locateExecutable(binary);
  if (!located) return `${binary}#missing`;
  try {
    const real = realpathSync(located);
    const { ino, size, mtimeMs } = statSync(real);
    return `${real}#${ino}:${size}:${Math.trunc(mtimeMs)}`;
  } catch {
    return `${located}#missing`;
  }
}

interface AgyRelease {
  readonly binary: string;
  readonly version?: string;
}

/** Whether a process that reported `running` when it started is older than the installed release. */
export function runsEarlierRelease(running: string | undefined, installed: string | undefined): boolean {
  return Boolean(running && installed) && compareVersions(running ?? "", installed ?? "") < 0;
}

export class AgyCli {
  readonly #settings: SettingsReader;
  readonly #home: string;
  readonly #releases = new Map<string, AgyRelease>();

  constructor(settings: SettingsReader, home: string = homedir()) {
    this.#settings = settings;
    this.#home = home;
  }

  /** The program the settings (or `AGY_BIN`) name, else where agy installs itself, else what PATH has. */
  get binary(): string {
    const chosen = this.#settings.get("agy.binary").trim();
    if (chosen) return chosen;
    const own = join(this.#home, ".local", "bin", "agy");
    return existsSync(own) ? own : "agy";
  }

  /** For a pane, which does not look at PATH. */
  get absoluteBinary(): string {
    return locateExecutable(this.binary) ?? join(this.#home, ".local", "bin", "agy");
  }

  get fingerprint(): string {
    return agyBinaryFingerprint(this.binary);
  }

  run(args: readonly string[], options?: RunOptions): Promise<ExecResult> {
    return runProgram(this.binary, args, options);
  }

  /** The installed release, read once for each executable file; a read that failed is tried again the next time. */
  async release(): Promise<AgyRelease> {
    const { binary, fingerprint } = this;
    const known = this.#releases.get(fingerprint);
    if (known) return known;
    const { code, stdout } = await this.run(["--version"], { timeoutMs: 10_000 });
    const version = code === 0 ? VERSION.exec(stdout)?.[1] : undefined;
    if (!version) return { binary };
    const release = { binary, version };
    this.#releases.set(fingerprint, release);
    return release;
  }
}
