import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { withFewColors } from "./png.mjs";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
/** Twice the size it is shown at, so it is sharp on every display. */
export const DENSITY = 2;

/** Writes what Chrome shows of a page of `width` × `height` CSS pixels to a PNG; where the page is empty it is clear. */
export function photograph(html, target, { height, width }) {
  const files = mkdtempSync(join(tmpdir(), "page-"));
  const [page, shot] = [join(files, "page.html"), join(files, "shot.png")];
  try {
    writeFileSync(page, html);
    execFileSync(
      CHROME,
      [
        "--headless",
        "--hide-scrollbars",
        "--default-background-color=00000000",
        `--user-data-dir=${join(files, "chrome")}`,
        `--force-device-scale-factor=${DENSITY}`,
        `--window-size=${width},${height}`,
        `--screenshot=${shot}`,
        pathToFileURL(page).href,
      ],
      { stdio: "ignore", timeout: 60_000 },
    );
    writeFileSync(target, withFewColors(readFileSync(shot)));
  } finally {
    rmSync(files, { recursive: true, force: true });
  }
}
