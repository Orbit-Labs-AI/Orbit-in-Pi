import { randomBytes } from "node:crypto";
import type { Dirent } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { namedType } from "../files/types.ts";
import { formatBytes, plural } from "../kit/text.ts";
import { codeHtml } from "./code.ts";
import { escapeHtml, htmlDocument } from "./html.ts";
import type { PageDocument } from "./page-document.ts";
import { pageFile } from "./page-files.ts";
import { sourceAddress } from "./reader-files.ts";
import { CODE_COLORS, PALETTE } from "./style.ts";

/** More of a log than anybody reads; the page says how much there is. */
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 2000;

/** These pages only show something, so they run no script and reach nothing. */
export const STATIC_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'";

const page = (file: string, body: string, attributes = ""): string =>
  htmlDocument({
    title: basename(file),
    style: [PALETTE, CODE_COLORS, pageFile("file.css")].join("\n"),
    body,
    attributes,
  });

export const messagePage = (file: string, message: string): string =>
  page(file, `<div><h1>${escapeHtml(basename(file))}</h1><p>${escapeHtml(message)}</p></div>`, 'class="message"');

/** Text as its bytes say it: UTF-8, or else GB 18030, which Chinese editors and exports still write. */
function decodeText(bytes: Buffer, whole: boolean): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: !whole });
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}

export async function textPage(file: string): Promise<string> {
  const handle = await open(file, "r");
  let bytes: Buffer;
  let size: number;
  try {
    ({ size } = await handle.stat());
    bytes = Buffer.alloc(Math.min(size, MAX_TEXT_BYTES));
    bytes = bytes.subarray(0, (await handle.read(bytes, 0, bytes.length, 0)).bytesRead);
  } finally {
    await handle.close();
  }
  if (!size) return messagePage(file, "Empty file");
  const text = decodeText(bytes, bytes.length === size);
  const lines = text.split("\n").length - Number(text.endsWith("\n"));
  const note =
    bytes.length < size ? `<p class="note">The first ${formatBytes(bytes.length)} of ${formatBytes(size)}.</p>\n` : "";
  const numbers = Array.from({ length: lines }, (_, index) => index + 1).join("\n");
  const code = codeHtml(text, extname(file).slice(1).toLowerCase() || basename(file).toLowerCase());
  return page(file, `${note}<div class="source"><pre class="lines">${numbers}</pre><pre>${code}</pre></div>`);
}

const isFolder = (entry: Dirent): boolean => entry.isDirectory();

export async function folderPage(folder: string): Promise<string> {
  const all = await readdir(folder, { withFileTypes: true });
  const visible = all.filter(({ name }) => !name.startsWith("."));
  const hidden = all.length > visible.length ? `, ${all.length - visible.length} hidden` : "";
  if (!visible.length) return messagePage(folder, `Empty folder${hidden}`);
  const entries = visible.sort(
    (a, b) => Number(isFolder(b)) - Number(isFolder(a)) || a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
  const rows = await Promise.all(
    entries.slice(0, MAX_ENTRIES).map(async (entry) => {
      const info = await stat(join(folder, entry.name)).catch(() => undefined);
      const folderHere = isFolder(entry);
      const cells = [
        `<td${folderHere ? ' class="dir"' : ""}>${escapeHtml(entry.name)}${folderHere ? "/" : ""}</td>`,
        `<td>${folderHere ? "Folder" : escapeHtml(extname(entry.name).slice(1).toUpperCase() || "File")}</td>`,
        `<td>${folderHere || !info ? "" : formatBytes(info.size)}</td>`,
        `<td>${info ? new Date(info.mtimeMs).toISOString().slice(0, 16).replace("T", " ") : ""}</td>`,
      ];
      return `<tr>${cells.join("")}</tr>`;
    }),
  );
  const more = entries.length > MAX_ENTRIES ? `, the first ${MAX_ENTRIES} shown` : "";
  return page(
    folder,
    `<main class="folder"><h1>${escapeHtml(basename(folder))}</h1><p>${plural(entries.length, "entry", "entries")}${more}${hidden}</p>
<table><thead><tr><th>Name</th><th>Kind</th><th>Size</th><th>Changed (UTC)</th></tr></thead><tbody>
${rows.join("\n")}
</tbody></table></main>`,
  );
}

export function mediaPage(file: string): PageDocument {
  const address = escapeHtml(sourceAddress(file));
  const { kind } = namedType(file) ?? {};
  const player =
    kind === "video" || kind === "audio"
      ? `<${kind} controls preload="metadata" src="${address}"></${kind}>`
      : `<img src="${address}" alt="${escapeHtml(basename(file))}">`;
  const nonce = randomBytes(18).toString("base64");
  const failure = `<script nonce="${nonce}">
    document.addEventListener("error", ({ target }) => {
      if (!target.matches?.("img, audio, video")) return;
      const action = target instanceof HTMLImageElement ? "shown" : "played";
      const message = document.title + " cannot be " + action + " here.";
      console.error(message);
      document.body.className = "message";
      target.replaceWith(message);
    }, true);
  </script>`;
  return {
    html: page(file, failure + player, 'class="media"'),
    policy: `${STATIC_POLICY}; script-src 'nonce-${nonce}'`,
    assets: "media",
  };
}

/** An SVG file as part of a page: its own scripts run there, as in the file. */
export function drawingPage(file: string, source: string): string {
  const drawing = source.replace(/^\s*<\?xml[^>]*\?>/, "");
  return htmlDocument({
    title: basename(file),
    style: `html, body { height: 100%; margin: 0; color-scheme: light dark; }\n${pageFile("file.css")}`,
    body: drawing,
    attributes: `class="drawing"${/prefers-color-scheme\s*:\s*dark/i.test(drawing) ? " data-themed" : ""}`,
  });
}
