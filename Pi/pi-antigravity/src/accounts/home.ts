import { existsSync, lstatSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** What every account shares with the agy the user runs in a terminal: instructions and customizations, never a sign-in. */
const SHARED_ENTRIES = ["GEMINI.md", "AGENTS.md", "config"];

/** A keychain every Mac has and only root can write. */
const SYSTEM_KEYCHAIN = "/Library/Keychains/System.keychain";

const KEYCHAIN_PREFERENCES = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>DefaultKeychain</key><array><dict>
<key>DbName</key><string>${SYSTEM_KEYCHAIN}</string>
<key>GUID</key><string>{87191ca3-0fc9-11d4-849a-000502b52122}</string>
<key>SubserviceType</key><integer>6</integer>
</dict></array></dict></plist>
`;

/** A path can name a different home by the time a sign-in or a confirmation ends. */
export function homeRemoval(home: string): (() => boolean) | undefined {
  const options = { bigint: true, throwIfNoEntry: false } as const;
  const saved = lstatSync(home, options);
  if (!saved?.isDirectory()) return undefined;
  return () => {
    const now = lstatSync(home, options);
    if (now?.ino !== saved.ino || now.dev !== saved.dev || now.birthtimeNs !== saved.birthtimeNs) return false;
    rmSync(home, { recursive: true, force: true, maxRetries: 2 });
    return true;
  };
}

export function linkFolder(source: string, target: string): void {
  symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
}

/** An entry the account has itself is never replaced, so its own file or folder opts out of sharing. */
function linkShared(geminiDir: string, shared: string): void {
  if (resolve(geminiDir) === resolve(shared)) return;
  for (const name of SHARED_ENTRIES) {
    const [source, target] = [join(shared, name), join(geminiDir, name)];
    try {
      if (lstatSync(target, { throwIfNoEntry: false })) continue;
      if (statSync(source).isDirectory()) linkFolder(source, target);
      else symlinkSync(source, target, "file");
    } catch {
      // Nothing to share, or no links on this platform: the account has AGY's defaults.
    }
  }
}

/**
 * agy tries the default keychain before its token file, and an isolated home has none: macOS then asks for one, and agy
 * gives up after five seconds, at every start with an expired (hourly) token. With a default keychain that refuses the
 * write, agy uses the account's token file at once. Root could write to the system keychain, so it is left alone.
 */
function keepTokensInFile(home: string): void {
  if (process.platform !== "darwin" || process.getuid?.() === 0) return;
  const library = join(home, "Library");
  const preferences = join(library, "Preferences", "com.apple.security.plist");
  if (existsSync(join(library, "Keychains")) || existsSync(preferences)) return;
  try {
    mkdirSync(dirname(preferences), { recursive: true, mode: 0o700 });
    writeFileSync(preferences, KEYCHAIN_PREFERENCES, { mode: 0o600, flag: "wx" });
  } catch {
    // Another Pi wrote it first, or the home is read-only: agy then waits for the dialog.
  }
}

/** Makes an account's home ready for agy, with what it shares with `shared`, the user's own `.gemini`. */
export function prepareHome(home: string, shared: string): void {
  const geminiDir = join(home, ".gemini");
  mkdirSync(join(geminiDir, "antigravity-cli"), { recursive: true, mode: 0o700 });
  keepTokensInFile(home);
  linkShared(geminiDir, shared);
}
