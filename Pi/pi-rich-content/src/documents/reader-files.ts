import { basename, join, normalize, sep } from "node:path";
import { mermaidBundle, packageFolder } from "../files/packages.ts";
import { PAGE_FOLDER } from "./page-files.ts";

/** What the plugin itself serves to a page; no file beside a page is reached under a name that begins with a dot. */
const OWN = "/.pi/";
const PACKAGES = [
  "marked",
  "pdfjs-dist",
  "xlcalc",
  "@silurus/ooxml-legacy-office",
  "@silurus/ooxml-opendocument",
  "@silurus/ooxml",
];

export const sourceAddress = (file: string): string => `${OWN}source/${encodeURIComponent(basename(file))}`;

/** Where the reader goes when it cannot show a text document: a plainer version made without it. */
export const CONVERTED_ADDRESS = `${OWN}converted`;

/** The file behind an address of the reader's own scripts, styles and engines; undefined for any other. */
export function readerFile(path: string): string | undefined {
  if (!path.startsWith(OWN)) return undefined;
  const wanted = path.slice(OWN.length);
  if (wanted === "mermaid.js") return mermaidBundle();
  const name = PACKAGES.find((item) => wanted.startsWith(`${item}/`));
  if (!name && !wanted.startsWith("page/")) return undefined;
  const folder = name ? packageFolder(name) : PAGE_FOLDER.replace(/[\\/]$/, "");
  const file = normalize(join(folder, wanted.slice((name ?? "page").length + 1)));
  return file.startsWith(folder + sep) ? file : undefined;
}
