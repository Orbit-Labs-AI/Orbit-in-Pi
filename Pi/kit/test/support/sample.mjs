import { join } from "node:path";
import { writeFiles } from "../../../../scripts/pi/testkit/files.mjs";

/** A package identity whose own folder is `root`. */
export const sample = (root, overrides = {}) => ({
  product: "Pi Sample",
  command: "sample",
  packageName: "@orbit-labs-ai/pi-sample",
  legacyPackageNames: ["@orbit/pi-sample"],
  version: "0.0.3",
  dataDir: "pi-sample",
  root,
  ...overrides,
});

export const SOURCE = "npm:@orbit-labs-ai/pi-sample@0.0.3";

export const CHANGELOG = `# Changelog

## Unreleased

- Not released yet.

## 0.0.5 — 2026-12-18

### Fixed

- **Five.** A fix in five.

## 0.0.4 — 2026-12-17

### Added

- Four.

## 0.0.3 — 2026-12-16

- Three.
`;

/** The numbers started again at 0.1.0, so the releases before it have higher ones. */
export const RESET_CHANGELOG = `# Changelog

## 0.1.1 — 2026-12-26

- After the reset.

## 0.1.0 — 2026-12-24

- The reset.

## Before 0.1.0

### 0.1.10 — 2026-12-22

- Ten.

### 0.1.9 — 2026-12-21

- Nine.
`;

export const RECORD = {
  schema: 1,
  version: "0.0.3",
  installedAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
};

/** Where npm puts the package, below an agent folder. */
export const NPM_FOLDER = "npm/node_modules/@orbit-labs-ai/pi-sample";

/** An agent folder in which the package is installed and has data. */
export function installed(agentDir, settings = {}) {
  writeFiles(agentDir, {
    "settings.json": { packages: [SOURCE], ...settings },
    [`${NPM_FOLDER}/package.json`]: { name: "@orbit-labs-ai/pi-sample", version: "0.0.3" },
    "pi-sample/state.json": RECORD,
    "pi-sample/data.txt": "keep",
  });
  return join(agentDir, "pi-sample");
}
