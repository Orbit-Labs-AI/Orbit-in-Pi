import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PAGE_FOLDER = fileURLToPath(new URL("page/", import.meta.url));

const files = new Map<string, string>();

export function pageFile(name: string): string {
  const known = files.get(name);
  if (known !== undefined) return known;
  const text = readFileSync(new URL(`page/${name}`, import.meta.url), "utf8");
  files.set(name, text);
  return text;
}
