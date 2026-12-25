import { constants } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/** A private profile and a pipe, with no background requests or new windows. Both browsers keep the sandbox. */
export function privateChrome(profile) {
  return [
    "--remote-debugging-pipe",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-domain-reliability",
    "--disable-breakpad",
    "--disable-crash-reporter",
    "--disable-crashpad-for-testing",
    "--metrics-recording-only",
    "--no-pings",
    "--password-store=basic",
    "--use-mock-keychain",
    "--disable-features=MediaRouter,OptimizationHints,Translate",
    "--block-new-web-contents",
    "--dns-prefetch-disable",
  ];
}

/** Permission descriptors the private browsers deny to every origin. */
export const DENIED_PERMISSIONS = Object.freeze(
  [
    "accelerometer",
    "background-fetch",
    "background-sync",
    "camera",
    "captured-surface-control",
    "clipboard-read",
    "clipboard-write",
    "display-capture",
    "geolocation",
    "gyroscope",
    "idle-detection",
    "keyboard-lock",
    "local-fonts",
    "local-network-access",
    "magnetometer",
    "microphone",
    "midi",
    "notifications",
    "payment-handler",
    "periodic-background-sync",
    "persistent-storage",
    "pointer-lock",
    "screen-wake-lock",
    "storage-access",
    "web-app-installation",
    "window-management",
  ]
    .map((name) => Object.freeze({ name }))
    .concat(Object.freeze({ name: "midi", sysex: true }), Object.freeze({ name: "push", userVisibleOnly: true })),
);

/** Fixed installed locations only. No PATH lookup, shell, download or installer. */
export async function discoverBrowser(explicit = process.env.PI_RICH_CONTENT_BROWSER) {
  if (
    explicit !== undefined &&
    (typeof explicit !== "string" || !isAbsolute(explicit) || /[\x00-\x1f\x7f]/.test(explicit))
  ) {
    throw new Error("The configured browser must be an absolute path.");
  }
  const candidates =
    explicit === undefined
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          join(homedir(), "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
          "/opt/google/chrome/chrome",
          "/usr/lib/chromium/chromium",
          "/usr/lib64/chromium-browser/chromium-browser",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/google-chrome",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/opt/homebrew/bin/chromium",
          "/usr/local/bin/chromium",
        ]
      : [explicit];
  for (const path of candidates) {
    try {
      const canonical = await realpath(path);
      if (!(await stat(canonical)).isFile()) continue;
      await access(canonical, constants.X_OK);
      // Shell launchers can fork and orphan a different browser PID. Only a
      // native executable can be the child whose identity the watchdog owns.
      const handle = await open(canonical, "r");
      let signature;
      try {
        const header = Buffer.alloc(4);
        await handle.read(header, 0, 4, 0);
        signature = header.toString("hex");
      } finally {
        await handle.close();
      }
      if (
        ![
          "7f454c46",
          "cffaedfe",
          "cefaedfe",
          "feedfacf",
          "feedface",
          "cafebabe",
          "bebafeca",
          "cafebabf",
          "bfbafeca",
        ].includes(signature)
      )
        continue;
      return canonical;
    } catch {
      /* Missing hosts are a fixed error, never a path-bearing diagnostic. */
    }
  }
  throw new Error("An installed Chrome or Chromium browser is required.");
}
