import { fileURLToPath } from "node:url";
import * as sdk from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";

export { sdk, tui };
export const sdkPath = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
export const sdkFile = (relative) => new URL(relative, import.meta.resolve("@earendil-works/pi-coding-agent"));
export const piVersion = sdk.VERSION;
const identity = (text) => text;
export const plainTheme = Object.fromEntries(
  [
    "heading",
    "link",
    "linkUrl",
    "code",
    "codeBlock",
    "codeBlockBorder",
    "quote",
    "quoteBorder",
    "hr",
    "listBullet",
    "bold",
    "italic",
    "strikethrough",
    "underline",
  ].map((key) => [key, identity]),
);
export const styledTheme = {
  ...plainTheme,
  heading: (text) => `\x1b[34m${text}\x1b[39m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
  codeBlockBorder: (text) => `\x1b[2m${text}\x1b[22m`,
  highlightCode: (code) => code.split("\n").map((line) => `\x1b[32m${line}\x1b[39m`),
};
