import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { posix } from "node:path";

export interface TerminalSetup {
  platform: NodeJS.Platform;
  terminals: { name: "Ghostty" | "Kitty"; path: string }[];
  /** An environment hint, not a graphics probe or a check of Pi's image settings. */
  usingCapableTerminal: boolean;
  brew?: string;
  reason: string;
  /** A recipe only: the caller must obtain explicit consent before executing it. */
  install?: { command: string; args: string[] };
  guidance: string[];
}

interface TerminalSetupOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Overrides the regular-file plus X_OK probe; must not execute the candidate. */
  isExecutable?: (path: string) => Promise<boolean>;
}

const GUIDE = "https://ghostty.org/docs/install/binary";

function absolutePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 4096 &&
    posix.isAbsolute(value) &&
    !value.startsWith("//") &&
    !/[\x00-\x1f\x7f-\x9f]/u.test(value)
  );
}

async function executableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** String environment values; anything else reads as empty. */
function envText(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  return typeof value === "string" ? value : "";
}

/** Malformed but present SSH/multiplexer markers are treated conservatively. */
function envPresent(env: NodeJS.ProcessEnv, key: string): boolean {
  return env[key] != null && env[key] !== "";
}

interface EnvironmentHints {
  program: string;
  multiplexed: boolean;
  remote: boolean;
  rex: boolean;
  capable: boolean;
}

/** A named different terminal takes precedence over possibly inherited markers. */
function capableTerminal(env: NodeJS.ProcessEnv, program: string, term: string): boolean {
  if (program) return program === "ghostty" || program === "kitty";
  return (
    term === "xterm-ghostty" ||
    term === "xterm-kitty" ||
    /^\d+$/u.test(envText(env, "KITTY_WINDOW_ID")) ||
    absolutePath(envText(env, "GHOSTTY_RESOURCES_DIR"))
  );
}

function environmentHints(env: NodeJS.ProcessEnv): EnvironmentHints {
  const program = envText(env, "TERM_PROGRAM").toLowerCase();
  const term = envText(env, "TERM").toLowerCase();
  const multiplexed =
    envPresent(env, "TMUX") ||
    envPresent(env, "STY") ||
    /^(?:tmux|screen)/u.test(term) ||
    program === "tmux" ||
    program === "screen";
  const remote = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"].some((key) => envPresent(env, key));
  const rex = program === "rex" || (!program && term === "xterm-rex");
  return { program, multiplexed, remote, rex, capable: rex || capableTerminal(env, program, term) };
}

/** At most 64 PATH fields, 32,768 characters total, 4096 per candidate. No relative/UNC paths. */
function searchDirectories(path: string): string[] {
  return path.length <= 32768
    ? [
        ...new Set(
          path
            .split(":", 64)
            .filter(absolutePath)
            .map((directory) => posix.normalize(directory)),
        ),
      ]
    : [];
}

/** macOS application folders: the system one and the user's own. */
function applicationRoots(home: string): string[] {
  return absolutePath(home) ? ["/Applications", posix.join(home, "Applications")] : ["/Applications"];
}

/** The first candidate the probe accepts; each distinct absolute path is probed once, in order. */
async function firstExecutable(
  paths: string[],
  probe: (path: string) => Promise<boolean>,
): Promise<string | undefined> {
  for (const path of new Set(paths)) {
    if (!absolutePath(path)) continue;
    try {
      if ((await probe(path)) === true) return path;
    } catch {
      /* Unavailable candidate. */
    }
  }
  return undefined;
}

const TERMINAL_BUNDLES = { Ghostty: ["Ghostty.app"], Kitty: ["kitty.app", "Kitty.app"] } as const;

/** Installed terminals, from PATH and on macOS the application bundles, plus Homebrew on macOS. */
async function findInstalled(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  options: TerminalSetupOptions,
): Promise<{ terminals: TerminalSetup["terminals"]; brew?: string }> {
  const probe = options.isExecutable ?? executableFile;
  const directories = searchDirectories(envText(env, "PATH"));
  const darwin = platform === "darwin";
  const roots = darwin ? applicationRoots(options.home ?? (envText(env, "HOME") || homedir())) : [];
  const terminals: TerminalSetup["terminals"] = [];
  for (const name of ["Ghostty", "Kitty"] as const) {
    const binary = name.toLowerCase();
    const bundles = roots.flatMap((root) =>
      TERMINAL_BUNDLES[name].map((bundle) => posix.join(root, bundle, "Contents/MacOS", binary)),
    );
    const path = await firstExecutable(
      [...directories.map((directory) => posix.join(directory, binary)), ...bundles],
      probe,
    );
    if (path) terminals.push({ name, path }); // Report only the first location per terminal.
  }
  if (!darwin) return { terminals };
  const brew = await firstExecutable(
    [...directories.map((directory) => posix.join(directory, "brew")), "/opt/homebrew/bin/brew", "/usr/local/bin/brew"],
    probe,
  );
  return brew ? { terminals, brew } : { terminals };
}

interface Diagnosis {
  reason: string;
  guidance: string[];
  install?: TerminalSetup["install"];
}

/** Why installation is or is not offered; the first matching situation wins. */
function diagnosis(setup: TerminalSetup, hints: EnvironmentHints, supported: boolean): Diagnosis {
  if (hints.remote) {
    return {
      reason: "SSH session: no desktop terminal installation is offered on this remote host.",
      guidance: [
        "If needed, install Ghostty or Kitty on your local desktop, not the SSH host, then reconnect from that terminal.",
      ],
    };
  }
  if (!supported) {
    return {
      reason: "This platform has no supported automatic desktop terminal setup.",
      guidance: [
        "Consult the official guide for platform availability; use a supported macOS/Linux desktop. No installation is planned here.",
      ],
    };
  }
  if (setup.usingCapableTerminal) {
    return {
      reason: hints.rex
        ? "The environment identifies a direct Rex session; no installation is needed."
        : "The environment identifies a direct Ghostty or Kitty session; no installation is needed.",
      guidance: [
        "Rendering still depends on actual graphics support and Pi image settings; environment detection alone is not a guarantee.",
      ],
    };
  }
  if (setup.terminals.length)
    return {
      reason: "Ghostty or Kitty is already installed; no additional terminal installation is needed.",
      guidance: [],
    };
  if (setup.platform === "darwin" && setup.brew) {
    return {
      reason: "No Ghostty or Kitty executable was found in the checked locations; Homebrew is available.",
      install: { command: setup.brew, args: ["install", "--cask", "ghostty"] },
      guidance: [
        "Installing Ghostty is optional and requires explicit consent. The Homebrew cask repackages the official signed DMG.",
      ],
    };
  }
  if (setup.platform === "darwin") {
    return {
      reason: "No Ghostty or Kitty executable or Homebrew was found in the checked locations.",
      guidance: [
        "Install Ghostty manually from the official signed macOS DMG if desired; this planner does not install Homebrew.",
      ],
    };
  }
  return {
    reason: "No Ghostty or Kitty executable was found in the checked PATH locations.",
    guidance: [
      "On Linux, choose a distro/community package using the official guide; packages and support vary. No repositories are added and no sudo command is run.",
    ],
  };
}

/** Notes about the session that apply whatever is installed. */
function environmentGuidance(hints: EnvironmentHints): string[] {
  const guidance: string[] = [];
  if (hints.multiplexed) {
    guidance.push(
      "Rich Content uses text math in tmux/screen. Run Pi directly in Ghostty or Kitty outside the multiplexer.",
    );
  }
  if (hints.program === "apple_terminal") {
    guidance.push(
      "Apple Terminal cannot display these graphics; installing another terminal does not change it. Do not force PI_IMAGE_PROTOCOL.",
    );
  }
  return guidance;
}

/** Inspect only named executables. Never launch apps, run commands, or read configuration. */
export async function inspectTerminalSetup(options: TerminalSetupOptions = {}): Promise<TerminalSetup> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const hints = environmentHints(env);
  const supported = platform === "darwin" || platform === "linux";
  const result: TerminalSetup = {
    platform,
    terminals: [],
    usingCapableTerminal: supported && !hints.multiplexed && hints.capable,
    reason: "",
    guidance: [],
  };
  if (supported) {
    const installed = await findInstalled(platform, env, options);
    result.terminals.push(...installed.terminals);
    if (installed.brew) result.brew = installed.brew;
  }
  result.guidance.push(...environmentGuidance(hints));
  const found = diagnosis(result, hints, supported);
  result.reason = found.reason;
  if (found.install) result.install = found.install;
  result.guidance.push(...found.guidance);
  if (supported && !hints.remote && !result.usingCapableTerminal) {
    result.guidance.push(
      "Open Ghostty or Kitty yourself, return to the same folder, and run pi --continue outside tmux/screen.",
    );
  }
  if (hints.multiplexed) result.reason = `This session is inside tmux/screen. ${result.reason}`;
  result.guidance.push(`Official Ghostty installation guide: ${GUIDE}`);
  return result;
}
