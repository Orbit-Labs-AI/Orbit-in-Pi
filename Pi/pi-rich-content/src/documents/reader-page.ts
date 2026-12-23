import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { basename, extname } from "node:path";
import { formatBytes } from "../kit/text.ts";
import { escapeHtml, htmlDocument } from "./html.ts";
import type { PageDocument } from "./page-document.ts";
import { pageFile } from "./page-files.ts";
import { PALETTE } from "./style.ts";

/** The optional readers name their base package, which no browser finds without this. */
const IMPORTS = JSON.stringify({
  imports: { "@silurus/ooxml/internal/companion": "/.pi/@silurus/ooxml/dist/internal-companion.mjs" },
});

/** The page around a PDF or Office document, and the rules it runs under: our own scripts, and no address outside. */
export function readerPage(file: string, reader: string): PageDocument {
  const nonce = randomBytes(18).toString("base64");
  const name = basename(file);
  const own = "'self' blob: data:";
  return {
    assets: "reader",
    policy: [
      "default-src 'none'",
      `script-src 'self' blob: 'wasm-unsafe-eval' 'nonce-${nonce}'`,
      "worker-src 'self' blob:",
      `style-src 'unsafe-inline' ${own}`,
      ...["connect-src", "img-src", "font-src", "media-src"].map((kind) => `${kind} ${own}`),
      ...["base-uri", "form-action", "object-src", "frame-src"].map((kind) => `${kind} 'none'`),
    ].join("; "),
    html: htmlDocument({
      title: name,
      style: [PALETTE, pageFile("reader.css")].join("\n"),
      head: `<script type="importmap" nonce="${nonce}">${IMPORTS}</script>\n`,
      attributes: `data-reader="${reader}" data-format="${escapeHtml(extname(name).slice(1).toLowerCase())}" data-name="${escapeHtml(name)}"`,
      // Said from the first byte: a large document takes seconds, and no spinner turns, since each of its frames would
      // be sent to the terminal.
      body: `<header></header>
<main id="stage"><section class="card"><h1>Opening ${escapeHtml(name)}</h1><p>${formatBytes(statSync(file).size)}</p></section></main>
<script type="module" src="/.pi/page/reader.mjs"></script>`,
    }),
  };
}
