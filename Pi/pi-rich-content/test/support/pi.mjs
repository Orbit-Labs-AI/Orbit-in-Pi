import { fileURLToPath } from "node:url";
import { PiSandbox } from "../../../../scripts/pi/testkit/sandbox.mjs";

export const toolDir = fileURLToPath(new URL("../..", import.meta.url));
export const graphics = { PI_HYPERLINKS: "1", PI_IMAGE_PROTOCOL: "kitty", TERM_PROGRAM: "ghostty" };
export const paste = (ui, path) => ui.type(`\x1b[200~${path}\x1b[201~`);

const opened = '#!/bin/sh\nprintf "%s\\n" "$@" >> "$HOME/opened"\n';
const copied = `#!/bin/sh
exec /usr/bin/env node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>require("fs").appendFileSync("copies",JSON.stringify(s)+"\\n"))'
`;

export function richPi(t, options = {}) {
  return PiSandbox.create(t, {
    tools: [toolDir],
    extensions: [fileURLToPath(new URL("./terminal-probes.ts", import.meta.url))],
    programs: { open: opened, "xdg-open": opened, pbcopy: copied, xclip: copied, "wl-copy": copied },
    ...options,
  });
}
