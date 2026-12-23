import { homedir } from "node:os";
import { basename } from "node:path";

const CONTROL = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
export const shortName = (path: string, limit?: number): string => basename(path).replace(CONTROL, "").slice(0, limit);
const CLIPBOARD = /^pi-clipboard-[0-9a-f-]{8,}(\.(?:png|jpe?g|gif|webp))$/i;

/** A file's name as people know it; Pi's name for a pasted picture says nothing. */
export function displayName(path: string): string {
  const name = shortName(path).trim();
  if (!name) return "file";
  const pasted = CLIPBOARD.exec(name)?.[1];
  if (pasted) return `clipboard${pasted.toLowerCase()}`;
  return name.length > 80 ? `${name.slice(0, 77)}…` : name;
}

/** The whole path (~ for the home folder), shortened in the middle: the reader sees what the model was given. */
export function displayPath(path: string, max = 100): string {
  const home = homedir();
  const plain = path.replace(CONTROL, "");
  const shown = plain === home || plain.startsWith(`${home}/`) ? `~${plain.slice(home.length)}` : plain;
  if (shown.length <= max) return shown;
  const tail = Math.floor((max - 1) * 0.6);
  return `${shown.slice(0, max - 1 - tail)}…${shown.slice(-tail)}`;
}
