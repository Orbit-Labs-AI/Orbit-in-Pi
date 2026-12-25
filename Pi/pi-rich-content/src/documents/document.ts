import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { fileType, PLAIN_TEXT } from "../files/types.ts";
import { errorMessage, formatBytes } from "../kit/text.ts";
import { drawingPage, mediaPage, messagePage, STATIC_POLICY } from "./file-pages.ts";
import { intoHead } from "./html.ts";
import type { PageDocument } from "./page-document.ts";
import { readerPage } from "./reader-page.ts";

const MAX_WEB_BYTES = 16 * 1024 * 1024;

async function webPage(file: string): Promise<string> {
  const { size } = await stat(file);
  if (size > MAX_WEB_BYTES) throw new Error(`${basename(file)} is larger than ${formatBytes(MAX_WEB_BYTES)}.`);
  return readFile(file, "utf8");
}

const fixed = async (html: string | Promise<string>): Promise<PageDocument> => ({
  html: await html,
  policy: STATIC_POLICY,
});

const PAGES = {
  web: async (file: string) => ({ html: await webPage(file), assets: "beside" as const }),
  drawing: async (file: string) => ({ html: drawingPage(file, await webPage(file)), assets: "beside" as const }),
  picture: mediaPage,
  media: mediaPage,
};

/** For a text document whose own reader gave up; it fails where nothing else can read it either. */
export const convertedDocument = async (file: string): Promise<PageDocument> =>
  fixed((await import("./converted-page.ts")).convertedPage(file));

export const problemDocument = (file: string, reason: string): Promise<PageDocument> =>
  fixed(messagePage(file, reason));

export async function pageDocument(file: string): Promise<PageDocument> {
  const type = fileType(file);
  if (!type) throw new Error("The file could not be found. It may have been moved or deleted.");
  try {
    if ("view" in type) return await readerPage(file, type);
    if (!type.reader) throw new Error("This kind of file has no preview. Click Open to use its default app.");
    return await PAGES[type.reader](file);
  } catch (error) {
    if (!type.source) throw error;
    return readerPage(file, PLAIN_TEXT, errorMessage(error));
  }
}

/** In a browser there is no chat to send to: the text goes to the clipboard, to be pasted into Pi. */
const BROWSER_SCRIPT = `<script>globalThis.artifact ??= { send(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  navigator.clipboard.writeText(text).then(() => alert('Copied. Paste it into Pi.'), () => prompt('Copy this into Pi:', text));
} };</script>`;

/** The page for the user's own browser where the file alone would not work; undefined when it does, or needs its own app. */
export async function browserDocument(file: string): Promise<string | undefined> {
  const reader = fileType(file)?.reader;
  if (reader === "markdown") return (await import("./markdown-page.ts")).browserMarkdown(file, await webPage(file));
  if (reader === "drawing") return (await PAGES[reader](file)).html;
  if (reader !== "web") return undefined;
  const html = await webPage(file);
  if (!/\bartifact\s*\??\.\s*send\b/.test(html)) return undefined;
  return intoHead(html, `<base href="${pathToFileURL(file).href}">${BROWSER_SCRIPT}`);
}
