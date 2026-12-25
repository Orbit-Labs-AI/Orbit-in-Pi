import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { writePdf } from "../support/pdf.mjs";
import { graphics, paste, richPi } from "../support/pi.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

test(
  "a mixed PDF and image survive a deleted chip, ↑, and reopening Pi with their numbers and bytes intact",
  { skip: !TERMINAL_PLATFORM },
  async (t) => {
    const pi = await richPi(t, {
      env: graphics,
      model: { input: ["text", "image"] },
      respond: (_, turn) => "Seen " + turn + ".",
    });
    const pdf = writePdf(join(pi.project, "report.pdf"));
    const image = join(pi.project, "figure.png");
    const bytes = noisePng(24, 24);
    writeFileSync(image, bytes);
    const options = { columns: 180, rows: 58, session: "mixed" };
    const ui = pi.terminal(t, options);
    await ui.see("Fixture ready");
    ui.type("Review ");
    paste(ui, [pdf, image].join("\n"));
    await ui.see("Review [PDF #1] [Image #2]");
    ui.key("BSpace", "BSpace");
    await ui.see((view) => !view.includes("[Image #2]"), "the second chip was deleted");
    paste(ui, image);
    await ui.see("Review [PDF #1] [Image #3]");
    ui.key("Enter");
    await ui.see("Seen 1.");
    const both = (view) =>
      view.includes("2 attachments") && view.includes("[PDF #1] report.pdf") && /\[Image #3\].*24×24/.test(view);
    await ui.see(both, "both live captions", 3000);
    ui.key("Up");
    await ui.see("Review [PDF #4] [Image #5]", "up restores the draft with fresh numbers");
    ui.key("Enter");
    await ui.see("Seen 2.");
    await ui.exit();
    const again = pi.terminal(t, options);
    await again.see("Fixture ready");
    await again.see(both, "both resumed captions", 3000);
    again.key("Up");
    await again.see(
      (view) => view.includes("click to view") && view.includes("Review [PDF #6] [Image #7]"),
      "the resumed prompt returns",
      3000,
    );
    again.key("Enter");
    await again.see("Seen 3.");
    await again.exit();
    for (const [i, request] of pi.model.requests.entries()) {
      const { content } = request.messages.findLast((message) => message.role === "user");
      assert.deepEqual(
        content.map((part) => part.type),
        ["text", "image_url"],
      );
      assert.ok(content[0].text.includes(`[PDF #${[1, 4, 6][i]}: ${pdf}]`));
      assert.match(content[0].text, /Attached files stay/);
      assert.ok(content[1].image_url.url.endsWith(bytes.toString("base64")));
    }
    const users = pi.session("mixed").filter((entry) => entry.message?.role === "user");
    assert.equal(users.length, 3);
    for (const { message } of users)
      assert.deepEqual(
        message.content.map((part) => part.type),
        ["text", "image"],
      );
    assert.equal(existsSync(join(pi.agentDir, "pi-rich-content", "artifacts")), false);
  },
);
