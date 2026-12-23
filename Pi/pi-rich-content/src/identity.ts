import { definePackage, slash } from "./kit/package.ts";

export const IDENTITY = definePackage(import.meta.url, {
  product: "Pi Rich Content",
  command: "rich",
  dataDir: "pi-rich-content",
});

/** Names widgets and session entries; the entries of saved sessions carry it. */
export const ID_PREFIX = "orbit.rich-content";
/** Names temporary folders: previews and the profiles of the private browsers. */
export const TEMP_PREFIX = "pi-rich";

export const command = (subcommand?: string): string => slash(IDENTITY, subcommand);
