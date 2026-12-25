import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { basename, extname } from "node:path";
import type { DocumentType } from "../files/types.ts";
import { formatBytes } from "../kit/text.ts";
import { escapeHtml, htmlDocument } from "./html.ts";
import type { PageDocument } from "./page-document.ts";
import { pageFile } from "./page-files.ts";
import { CODE_COLORS, PALETTE } from "./style.ts";

/** The optional readers name their base package, which no browser finds without this. */
const IMPORTS = JSON.stringify({
  imports: { "@silurus/ooxml/internal/companion": "/.pi/@silurus/ooxml/dist/internal-companion.mjs" },
});

/** The page around a PDF or Office document, and the rules it runs under: our own scripts, and no address outside. */
export async function readerPage(file: string, type: DocumentType, reason = ""): Promise<PageDocument> {
  const { reader, view, prepare, maxMB } = type;
  const { size, ino, mtimeMs, ctimeMs } = statSync(file);
  if (maxMB && size > maxMB * 1024 ** 2)
    throw new Error(
      `${basename(file)} has ${formatBytes(size)}; at most ${formatBytes(maxMB * 1024 ** 2)} can be shown.`,
    );
  const prose =
    reader === "markdown" || view === "notebook"
      ? await (await import("./markdown-page.ts")).manuscript(file, view === "notebook")
      : undefined;
  const data = prose?.data ?? (prepare && (await (await import("./prepare.ts")).prepareFile(file, prepare, size)));
  const serialized = data === undefined ? "" : JSON.stringify(data).replaceAll("<", "\\u003c");
  if (Buffer.byteLength(serialized) + Buffer.byteLength(prose?.body ?? "") > 40 * 1024 ** 2)
    throw new Error("The rendered document exceeds 40 MB.");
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
      style: [prose?.style ?? PALETTE, view === "lines" ? CODE_COLORS : "", pageFile("reader.css")].join("\n"),
      head:
        view === "office"
          ? `<script type="importmap" nonce="${nonce}">${IMPORTS}</script>\n`
          : prose
            ? '<meta http-equiv="Content-Security-Policy" content="img-src data:; font-src data:; connect-src \'self\'">\n'
            : "",
      attributes: `data-revision="${ino}:${size}:${mtimeMs}:${ctimeMs}" data-reader="${reader}" data-view="${view}" data-size="${size}" data-format="${escapeHtml(type.syntax ?? extname(name).slice(1).toLowerCase())}" data-reason="${escapeHtml(reason.slice(0, 500))}"${type.source ? " data-source" : ""} data-name="${escapeHtml(name)}"`,
      // Said from the first byte: a large document takes seconds, and no spinner turns, since each of its frames would
      // be sent to the terminal.
      body: `<header></header>
<main id="stage">${prose?.body ?? `<section class="card"><h1>Opening ${escapeHtml(name)}</h1><p>${formatBytes(size)}</p></section>`}</main>
${prose?.diagrams ? '<script src="/.pi/mermaid.js"></script><script src="/.pi/page/diagrams.js"></script>' : ""}
${serialized ? `<script type="application/json" id="prepared">${serialized}</script>` : ""}
<script type="module" src="/.pi/page/reader.mjs"></script>`,
    }),
  };
}
