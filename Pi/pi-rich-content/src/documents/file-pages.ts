import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import { namedType } from "../files/types.ts";
import { escapeHtml, htmlDocument } from "./html.ts";
import type { PageDocument } from "./page-document.ts";
import { pageFile } from "./page-files.ts";
import { sourceAddress } from "./reader-files.ts";
import { PALETTE } from "./style.ts";

/** These pages only show something, so they run no script and reach nothing. */
export const STATIC_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'";

const page = (file: string, body: string, attributes = ""): string =>
  htmlDocument({
    title: basename(file),
    style: [PALETTE, pageFile("file.css")].join("\n"),
    body,
    attributes,
  });

export const messagePage = (file: string, message: string): string =>
  page(file, `<div><h1>${escapeHtml(basename(file))}</h1><p>${escapeHtml(message)}</p></div>`, 'class="message"');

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
      const message = document.title + " cannot be " + action + " here. Click Open to use its default app.";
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
