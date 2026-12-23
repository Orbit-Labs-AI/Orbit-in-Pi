import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { PackageIdentity } from "../package.ts";
import { changelogBetween, changelogFromTarball } from "./changelog.ts";
import { compareVersions, isVersion } from "./versions.ts";

const TIMEOUT_MS = 20_000;

interface NpmOptions {
  readonly exec: ExtensionAPI["exec"];
  /** Pi's npmCommand setting, which Pi's own updates run too. */
  readonly npmCommand?: () => readonly string[] | undefined;
  /** Where npm runs: the agent directory, so that a project's .npmrc does not apply. */
  readonly cwd: string;
  readonly fetch?: typeof fetch;
}

/** `npm view --json` prints a value, and npm 12 an array of values. */
export function npmViewValues(stdout: string): string[] {
  try {
    const parsed: unknown = JSON.parse(stdout.trim());
    return (Array.isArray(parsed) ? parsed : [parsed]).filter((value) => typeof value === "string");
  } catch {
    return [];
  }
}

export class NpmPackage {
  readonly #identity: PackageIdentity;
  readonly #options: NpmOptions;

  constructor(identity: PackageIdentity, options: NpmOptions) {
    this.#identity = identity;
    this.#options = options;
  }

  async latest(): Promise<string | undefined> {
    const versions = await this.#view(this.#identity.packageName, "version");
    return versions.filter(isVersion).sort(compareVersions).at(-1);
  }

  /** What changed from the installed version to this one, read from that release's own tarball. */
  async notes(version: string): Promise<string | undefined> {
    const { packageName, version: installed } = this.#identity;
    const url = (await this.#view(`${packageName}@${version}`, "dist.tarball")).at(-1);
    if (!url?.startsWith("https://")) return undefined;
    try {
      const response = await (this.#options.fetch ?? fetch)(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const text = response.ok ? changelogFromTarball(new Uint8Array(await response.arrayBuffer())) : undefined;
      return text ? changelogBetween(text, installed, version, packageName) || undefined : undefined;
    } catch {
      return undefined;
    }
  }

  async #view(spec: string, field: string): Promise<string[]> {
    if (process.env.PI_OFFLINE) return [];
    const [command = "npm", ...prefix] = this.#options.npmCommand?.() ?? [];
    try {
      const { exec, cwd } = this.#options;
      const result = await exec(command, [...prefix, "view", spec, field, "--json"], { cwd, timeout: TIMEOUT_MS });
      return result.code === 0 ? npmViewValues(result.stdout) : [];
    } catch {
      return [];
    }
  }
}
