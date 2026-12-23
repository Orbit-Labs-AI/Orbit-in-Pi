import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { escapeHtml, intoHead } from "./html.ts";

const TEXTUTIL = "/usr/bin/textutil";
const MAX_BYTES = 32 * 1024 * 1024;

const STYLE = `<style>
:root { color-scheme: light; }
body { max-width: 760px; margin: 0 auto; padding: 24px; }
.note { margin: 0 0 24px; padding: 8px 12px; border-radius: 8px; background: #eef2fb; color: #52607c; font: 13px/1.5 system-ui, sans-serif; }
</style>`;

/**
 * What macOS reads of a text document no reader here can open, such as RTF or a Word file from the nineties: the text
 * with its plain formatting, without the layout.
 */
export async function convertedPage(file: string): Promise<string> {
  const options = { timeout: 10_000, maxBuffer: MAX_BYTES };
  const { stdout } = await promisify(execFile)(TEXTUTIL, ["-convert", "html", "-stdout", file], options);
  const note = `<p class="note">The text of ${escapeHtml(basename(file))}. Its layout cannot be shown here.</p>`;
  return intoHead(stdout, STYLE).replace(/<body[^>]*>/i, (body) => `${body}\n${note}`);
}
