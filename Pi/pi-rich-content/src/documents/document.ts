import { readFile, stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { fileType, type Reader } from "../files/types.ts";
import { formatBytes } from "../kit/text.ts";
import { loadImages } from "../pictures/assets.ts";
import { convertedPage } from "./converted-page.ts";
import { drawingPage, folderPage, mediaPage, messagePage, STATIC_POLICY, textPage } from "./file-pages.ts";
import { intoHead } from "./html.ts";
import { imageReferences, markdownPage } from "./markdown-page.ts";
import type { PageDocument } from "./page-document.ts";
import { readerPage } from "./reader-page.ts";

const MAX_WEB_BYTES = 16 * 1024 * 1024;

async function webPage(file: string): Promise<string> {
  const { size } = await stat(file);
  if (size > MAX_WEB_BYTES) throw new Error(`${basename(file)} is larger than ${formatBytes(MAX_WEB_BYTES)}.`);
  return readFile(file, "utf8");
}

async function markdownFile(file: string): Promise<string> {
  const source = await webPage(file);
  const folder = dirname(file);
  const images = await loadImages(imageReferences(source), { cwd: folder });
  return markdownPage(source, { title: basename(file), images, folder });
}

const fixed = async (html: string | Promise<string>): Promise<PageDocument> => ({
  html: await html,
  policy: STATIC_POLICY,
});

const PAGES: Readonly<Record<Reader, (file: string) => PageDocument | Promise<PageDocument>>> = {
  web: async (file) => ({ html: await webPage(file), assets: "beside" }),
  drawing: async (file) => ({ html: drawingPage(file, await webPage(file)), assets: "beside" }),
  // Markdown carries its own policy in the page, which also holds in the user's browser.
  markdown: async (file) => ({ html: await markdownFile(file) }),
  pdf: (file) => readerPage(file, "pdf"),
  word: (file) => readerPage(file, "word"),
  slides: (file) => readerPage(file, "slides"),
  sheet: (file) => readerPage(file, "sheet"),
  picture: mediaPage,
  media: mediaPage,
  folder: (file) => fixed(folderPage(file)),
  converted: (file) => convertedDocument(file),
  text: (file) => fixed(textPage(file)),
};

/** For a text document whose own reader gave up; it fails where nothing else can read it either. */
export const convertedDocument = (file: string): Promise<PageDocument> => fixed(convertedPage(file));

export const problemDocument = (file: string, reason: string): Promise<PageDocument> =>
  fixed(messagePage(file, reason));

export async function pageDocument(file: string): Promise<PageDocument> {
  const type = fileType(file);
  if (!type) throw new Error("The file is no longer there.");
  const { reader } = type;
  if (!reader) throw new Error("This kind of file has no preview.");
  return PAGES[reader](file);
}

/** In a browser there is no chat to send to: the text goes to the clipboard, to be pasted into Pi. */
const BROWSER_SCRIPT = `<script>globalThis.artifact ??= { send(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  navigator.clipboard.writeText(text).then(() => alert('Copied. Paste it into Pi.'), () => prompt('Copy this into Pi:', text));
} };</script>`;

/** The page for the user's own browser where the file alone would not work; undefined when it does, or needs its own app. */
export async function browserDocument(file: string): Promise<string | undefined> {
  const reader = fileType(file)?.reader;
  if (reader === "markdown" || reader === "drawing") return (await PAGES[reader](file)).html;
  if (reader !== "web") return undefined;
  const html = await webPage(file);
  if (!/\bartifact\s*\??\.\s*send\b/.test(html)) return undefined;
  return intoHead(html, `<base href="${pathToFileURL(file).href}">${BROWSER_SCRIPT}`);
}
