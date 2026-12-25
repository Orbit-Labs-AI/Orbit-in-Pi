import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";

export const toolDir = fileURLToPath(new URL("../..", import.meta.url));
export const graphics = { PI_HYPERLINKS: "1", PI_IMAGE_PROTOCOL: "kitty", TERM_PROGRAM: "ghostty" };
export const paste = (ui, path) => ui.type(`\x1b[200~${path}\x1b[201~`);

const opened = '#!/bin/sh\nprintf "%s\\n" "$@" >> "$HOME/opened"\n';
const copied = `#!/bin/sh
exec /usr/bin/env node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>require("fs").appendFileSync("copies",JSON.stringify(s)+"\\n"))'
`;

export function richPi(t, { programs, ...options } = {}) {
  return PiSandbox.create(t, {
    tools: [toolDir],
    extensions: [fileURLToPath(new URL("./terminal-probes.ts", import.meta.url))],
    programs: { open: opened, "xdg-open": opened, pbcopy: copied, xclip: copied, "wl-copy": copied, ...programs },
    ...options,
  });
}

/** What the system's opener was called with, one by one; a line that is still being written doesn't count. */
export function openedOutside(pi) {
  const log = join(pi.home, "opened");
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(0, -1) : [];
}

/** The program behind `rex` in these tests. */
export const REX = fileURLToPath(new URL("../../../../scripts/pi/testkit/rex.mjs", import.meta.url));

/** Pi in a Rex that only keeps a record of its panes. What opens there, a test starts in a terminal of its own. */
export async function piInRex(t, { env, ...options } = {}) {
  const pi = await richPi(t, {
    ...options,
    programs: { rex: `#!/bin/sh\nexec '${process.execPath}' '${REX}' "$@"\n` },
    env: { ...env, REX_BLOCK: FakeRex.PI },
  });
  const state = join(pi.root, "rex.json");
  pi.env.FAKE_REX_STATE = state;
  pi.env.FAKE_REX_LOG = join(pi.root, "rex.log");
  const rex = () => new FakeRex({ state: existsSync(state) ? readJson(state) : undefined });
  return { pi, rex };
}
