import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { press, replyTo } from "../test/support/replies.mjs";

const sample = (name) => fileURLToPath(new URL(`samples/${name}`, import.meta.url));

const ANSWER = String.raw`Two of the three claims in the summary hold.

| Claim | The sheet says | |
| --- | --- | :-: |
| Revenue grew in every region | yes, from Q1 to Q4 | ✓ |
| North led in each quarter | no, **West led in Q2** | ✗ |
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
  ui.type("match the data in ");
  paste("revenue.xlsx");
  ui.key("BSpace");
  ui.send("?");
  await ui.see("three of four quarters");
  ui.clickOn("[Word #1]");
  await ui.see(/1\/2 .*More +Close/, "the viewer");
  // The chat is narrower now and draws its formula again, which moves the text below it.
  await delay(800);
}

const scene = {
  title: "pi",
  folder: "harbor",
  settings: { defaultProjectTrust: "always" },
  columns: 128,
  rows: 38,
  respond: () => ANSWER,
  prepare(cwd) {
    for (const file of ["annual-report.docx", "revenue.xlsx"]) copyFileSync(sample(file), join(cwd, file));
  },
};

/** Presses the mouse on a cell of the page, and lets go of it there or, as slowly as a hand, on another one. */
async function click(ui, from, to) {
  ui.type(`\x1b[<0;${from.join(";")}M`);
  if (to) {
    await delay(100);
    ui.type(`\x1b[<32;${to.join(";")}M`);
    await delay(100);
  }
  ui.type(`\x1b[<0;${(to ?? from).join(";")}m`);
}

/** Where things stand on the page of the report: the claim of its summary that is wrong, and what else is chosen. */
const PLACES = {
  margin: [71, 20],
  subtitle: [82, 10],
  claim: [
    [89, 12],
    [101, 12],
  ],
  summary: [101, 13],
  chart: [97, 19],
  rows: [
    [99, 27],
    [99, 28],
  ],
};

/** So long after a click the page has drawn what was chosen, also on a busy machine. */
const PICKED_MS = 1_000;

/** Drags over cells of the page in the viewer until something is selected: the page may still be drawing. */
async function select(ui, from, to, tries = 10) {
  await ui.see((view) => !view.includes("Copied"), "the notice of an earlier selection is gone");
  await click(ui, from, to);
  try {
    await ui.see("Copied", "a selection in the page", 800);
  } catch (error) {
    if (tries === 0) throw error;
    await select(ui, from, to, tries - 1);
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
      await replyTo(ui, "North led in three", "quarters", "Say which quarter West led.");
      // The claim of the report that is wrong, and its comment opened again where it stands.
      await delay(2500);
      await select(ui, ...PLACES.claim);
      press(ui, "reply");
      ui.type("Change this to three of four.");
      ui.key("Enter");
      const chat = (view) => view.replace(/│.*/g, "").replace(/\s+/g, " ");
      await ui.see((view) => chat(view).includes("“North led in each quarter”"), "the claim, and nothing before it");
      await click(ui, [95, 12]);
      await delay(500);
    },
  },
  {
    name: "blocks",
    ...scene,
    async act(ui, cwd) {
      await ask(ui, cwd);
      await delay(1500);
      await click(ui, PLACES.margin);
      press(ui, "select");
      await ui.see(/Esc (?:ends selection|done)/, "the mode for blocks");
      // The line below the title has its comment already. The next one is about the claim, the chart and the rows that disprove it.
      await click(ui, PLACES.subtitle);
      await delay(PICKED_MS);
      press(ui, "reply");
      await delay(PICKED_MS);
      ui.type("Add the date of the meeting.");
      ui.key("Enter");
      await ui.see("[Reply #1]");
      for (const place of [[PLACES.summary], [PLACES.chart], PLACES.rows]) {
        await click(ui, ...place);
        await delay(PICKED_MS);
      }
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
