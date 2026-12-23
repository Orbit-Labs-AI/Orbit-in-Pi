import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** What would lead agy to another account's data or to the desktop's keyring. */
const OTHER_DATA = [
  "AGY_GEMINI_DIR",
  "AGY_APP_DATA_DIR",
  "JETSKI_APP_DATA_DIR",
  "GEMINI_HOME",
  "DBUS_SESSION_BUS_ADDRESS",
  "GNOME_KEYRING_CONTROL",
  "GNOME_KEYRING_PID",
];

/** Pi's own pane and sidecar: a process of Pi's would rename Pi's tab with them, or could be reached with Pi's token. */
export const OF_PI = ["REX_BLOCK", "ANTIGRAVITY_SIDECAR_UI_TOKEN"];

/** Where AGY's own tools (git, gh, npm …) find the user's settings although their home is the account's. */
const TOOL_SETTINGS: Readonly<Record<string, readonly string[]>> = {
  GIT_CONFIG_GLOBAL: [".gitconfig", ".config/git/config"],
  GH_CONFIG_DIR: [".config/gh"],
  NPM_CONFIG_USERCONFIG: [".npmrc"],
  NPM_CONFIG_CACHE: [".npm"],
  DOCKER_CONFIG: [".docker"],
  CARGO_HOME: [".cargo"],
  RUSTUP_HOME: [".rustup"],
  GOPATH: ["go"],
  GNUPGHOME: [".gnupg"],
  KUBECONFIG: [".kube/config"],
  AWS_CONFIG_FILE: [".aws/config"],
  AWS_SHARED_CREDENTIALS_FILE: [".aws/credentials"],
};

export interface EnvironmentChanges {
  readonly unset: readonly string[];
  readonly set: Readonly<Record<string, string>>;
}

/** What a program needs to run as the account that lives in `home`. Variables the user set themselves stay. */
export function accountEnvironment(home: string, base: NodeJS.ProcessEnv = process.env): EnvironmentChanges {
  const set: Record<string, string> = { HOME: home, ...(process.platform === "win32" ? { USERPROFILE: home } : {}) };
  const present = new Set(Object.keys(base).flatMap((name) => (base[name] ? name.toUpperCase() : [])));
  for (const [name, places] of Object.entries(TOOL_SETTINGS)) {
    const found = places.map((place) => join(base.HOME || homedir(), place)).find((path) => existsSync(path));
    if (found && !present.has(name)) set[name] = found;
  }
  return { unset: OTHER_DATA, set };
}
