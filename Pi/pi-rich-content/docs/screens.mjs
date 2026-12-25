import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { drag, press } from "../test/support/replies.mjs";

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

const DRAFT = [
  "## Follow-up on Harbor Coffee",
  "- Check **Q2 numbers** in `revenue.xlsx`",
  String.raw`- Verify $\frac{7.4 - 4.3}{4.3} \approx 0.721$ inline`,
  "- [ ] Update the summary table",
  "> North led in three of four quarters.",
  "```sql",
  "SELECT region, q2 FROM revenue ORDER BY q2 DESC;",
  "```",
].join("\n");

/** Asks about two files, and opens the first beside the chat. */
async function ask(ui, cwd) {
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
  // The chat is narrower now and draws its formula again, which moves the text below it.
  await delay(800);
}

const scene = {
  title: "pi",
  folder: "harbor",
  columns: 134,
  rows: 37,
  respond: () => ANSWER,
  prepare(cwd) {
    for (const file of ["annual-report.docx", "revenue.xlsx"]) copyFileSync(sample(file), join(cwd, file));
  },
};

/** Drags over cells of the page in the viewer until something is selected: the page may still be drawing. */
async function select(ui, [column, row], [last, below], tries = 10) {
  await ui.see((view) => !view.includes("Copied"), "the notice of an earlier selection is gone");
  ui.type(`\x1b[<0;${column};${row}M`);
  ui.type(`\x1b[<32;${last};${below}M`);
  ui.type(`\x1b[<0;${last};${below}m`);
  try {
    await ui.see("Copied", "a selection in the page", 800);
  } catch (error) {
    if (tries === 0) throw error;
    await select(ui, [column, row], [last, below], tries - 1);
  }
}

/** Pictures of the real Pi for the README: `node scripts/pi/figures/screenshot.mjs Pi/pi-rich-content`. */
export default [
  { name: "screen", ...scene, act: ask },
  {
    name: "replies",
    ...scene,
    async act(ui, cwd) {
      await ask(ui, cwd);
      drag(ui, "North led in three", "quarters");
      press(ui, "reply");
      await ui.see("[Reply #1]");
      ui.type("Say which quarter West led.");
      // A sentence below the table of the report, then the claim that is wrong.
      await select(ui, [96, 32], [112, 32]);
      press(ui, "reply");
      ui.type("Say how much they brought in.");
      ui.key("Enter");
      await ui.see("[Reply #2]");
      await select(ui, [92, 13], [106, 13]);
      press(ui, "reply");
      ui.type("Change this to three of four.");
    },
  },
  {
    name: "editor",
    title: "pi",
    folder: "harbor",
    columns: 96,
    rows: 28,
    respond: () =>
      "Revenue grew in every region from Q1 to Q4.\n\n- **North** led in three of four quarters (4.3 → 7.4 million).\n- **West** led in Q2 at 5.4 million against North's 5.1.",
    async act(ui) {
      ui.send("Summarize Harbor Coffee's Q1–Q4 report.");
      await ui.see("5.1.");
      ui.type(`\x1b[200~${DRAFT}\x1b[201~`);
      await ui.see("Follow-up on Harbor Coffee");
      await ui.see("for source");
      ui.clickOn("Q2 numbers");
      await ui.see("**Q2 numbers**");
    },
  },
];
