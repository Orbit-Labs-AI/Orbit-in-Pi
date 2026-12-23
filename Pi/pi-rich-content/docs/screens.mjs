import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sample = (name) => fileURLToPath(new URL(`samples/${name}`, import.meta.url));

const ANSWER = String.raw`Two of the three claims in the summary hold.

| Claim | The sheet says | |
| --- | --- | :-: |
| Revenue grew in every region | from Q1 to Q4, yes | ✓ |
| North led in each quarter | **West led in Q2**: 5.4 against 5.1 | ✗ |
| North closed 72 percent higher | 72.1 percent | ✓ |

The growth of North over the year:

$$g = \frac{R_{Q4} - R_{Q1}}{R_{Q1}} = \frac{7.4 - 4.3}{4.3} \approx 0.721$$

I would write “North led in three of four quarters”.`;

/** Pictures of the real Pi for the README: `node scripts/pi/figures/screenshot.mjs Pi/pi-rich-content`. */
export default [
  {
    name: "screen",
    title: "pi",
    folder: "harbor",
    columns: 134,
    rows: 37,
    respond: () => ANSWER,
    prepare(cwd) {
      for (const file of ["annual-report.docx", "revenue.xlsx"]) copyFileSync(sample(file), join(cwd, file));
    },
    async act(ui, cwd) {
      const paste = (file) => ui.type(`\x1b[200~${join(cwd, file)}\x1b[201~`);
      ui.type("Does the summary in ");
      paste("annual-report.docx");
      ui.type("match the numbers in ");
      paste("revenue.xlsx");
      ui.key("BSpace");
      ui.send("?");
      await ui.see("three of four quarters");
      ui.clickOn("[Word #1]");
      await ui.see("Reload", "the viewer");
    },
  },
];
