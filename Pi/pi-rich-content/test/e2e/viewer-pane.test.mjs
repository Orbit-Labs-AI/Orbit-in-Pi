import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readJson, readLines } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { FakeRex } from "../../../../scripts/pi/testkit/rex.mjs";
import { Terminal } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { graphics, paste, REX, richPi } from "../support/pi.mjs";
import { DEAD, pidOf, TOGGLE, viewerSession } from "../support/viewer-session.mjs";
import { noisePng, plainPng } from "../support/visual-fixtures.mjs";
const MOVE = process.platform === "darwin" ? "\x1b[101;6u" : "\x1b[101;7u";
const answer = ({ messages }) => {
  const last = messages.at(-1);
  if (last.role === "tool") return "Choose in the page.";
  if (textOf(last).startsWith("From the artifact")) return "Choice received.";
  return {
    tool: "artifact",
    args: {
      title: "Plans",
      html: '<button style="position:fixed;inset:0;width:100%" onclick="artifact.send(\'B\')">B</button>',
    },
  };
};

async function idle(ui, tag) {
  ui.send("/fixture-idle " + tag);
  await ui.see("Fixture idle " + tag);
}

async function inRex(t, { respond = answer, open = "side", columns = 120, mode = "regular" } = {}) {
  const session = await viewerSession(t, { mode, respond, columns, open });
  const launch = async (title, expected = columns < 96 ? "pi / Viewer" : "pi | Viewer") => {
    await session.ui.see(() => session.rex().picture === expected, expected, 6000);
    return session.pane(title);
  };
  return Object.assign(session, { launch });
}

test(
  "a real pane can zoom a long photo, hide during decoding and reopen the same item",
  { timeout: 40000 },
  async (t) => {
    const { ui, pi, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 180 });
    const file = join(pi.project, "strip.png");
    writeFileSync(file, plainPng(50000, 20));
    pi.model.respond = () => "See [the strip](file://" + file + ") here.";
    ui.send("Photo");
    await ui.see("the strip");
    await idle(ui, "photo");
    ui.clickOn("the strip");
    const pane = await launch("strip.png");
    pane.type("1");
    await pane.see(/100%/, "the camera uses the original width");
    ui.type(TOGGLE);
    await until(() => rex().picture === "pi" && DEAD(pane), "the viewer returned its terminal");
    ui.type(TOGGLE);
    const again = await launch("strip.png");
    await again.see(/strip\.png .* 100%/, "the selected photo returned at the same scale");
    again.type("0");
    await again.see(/strip\.png .* [1-5]%/, "the real width still controls Fit");
    again.type("q");
    await until(() => DEAD(again), "the decoder does not keep the pane alive");
  },
);

test(
  "a tap puts the artifact away and restores it across reload, without touching a draft",
  { timeout: 45000 },
  async (t) => {
    const { ui, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 180 });
    ui.send("Choose.");
    const pane = await launch();
    await ui.see("Choose in the page.");
    await ui.see("▣ Plans", "the artifact below the editor", 4000);
    const block = rex().panes[0];
    ui.clickOn("▣ Plans");
    await until(() => DEAD(pane) && !rex().panes.length, "the hidden page needs no pane");
    ui.send("/reload");
    await ui.see("load 2");
    await ui.see("▣ Plans");
    ui.type("A draft");
    ui.clickOn("▣ Plans");
    const back = await launch();
    assert.notEqual(rex().panes[0], block, "the same viewer borrows a new pane");
    assert.equal(rex().state.focused, FakeRex.PI);
    ui.type(" still here");
    await ui.see("A draft still here");
    ui.type(MOVE);
    await ui.see(/Plans .*Close/, "the same artifact moved inside Pi");
    await until(() => DEAD(back) && !rex().panes.length, "the old pane went away");
    ui.clickOn("▣ Plans");
    await ui.see((v) => !/Plans .*Close/.test(v) && v.includes("A draft still here"), "the title hides the dock");
    ui.clickOn("▣ Plans");
    await ui.see(/Plans .*Close/, "the title restores the dock");
    ui.key("C-u");
    ui.send("/new");
    await ui.see(
      (v) => !v.includes("▣ Plans") && !v.includes("Choose in the page.") && !/Plans .*Close/.test(v),
      "an empty branch",
    );
    await ui.exit();
  },
);

test(
  "in regular Pi a Rex pane shows a live artifact, sends to this chat across reload and stays closed until reopened",
  { timeout: 60_000 },
  async (t) => {
    const { ui, pi, rex, launch } = await inRex(t);
    ui.send("Compare.");
    const pane = await launch();
    await ui.see("Choose in the page.");
    assert.deepEqual(rex().shares, { pi: 0.5, Viewer: 0.5 });
    assert.equal(rex().state.focused, FakeRex.PI);
    assert.doesNotMatch(ui.screen, /Plans .*Close/);
    await pane.see(/Click to type in the page/, "the keyboard is in the chat");
    pane.type(MOVE);
    await ui.see("The dock needs fullscreen Pi", "the current pane stays open in regular mode");
    assert.equal(rex().picture, "pi | Viewer");
    // Ctrl+Z in Pi stops its whole process group. The pane beside it goes on.
    process.kill(-pidOf(ui), "SIGSTOP");
    pane.type("\x1b[I");
    await pane.see(/Keys go to the page · Esc back to the chat/, "the terminal gave the pane the keyboard");
    pane.type("\x1b[O");
    await pane.see(/Click to type in the page/);
    process.kill(-pidOf(ui), "SIGCONT");
    pane.resize(71, 24);
    await pane.see(
      (view) => /Plans .*Close/.test(view.split("\n")[0]) && view.split("\n")[23]?.includes("Click to type"),
      "the viewer follows the pane's actual size",
    );
    const result = textOf(pi.model.requests[1].messages.at(-1));
    assert.match(result, /beside the chat/);
    assert.match(result, /No errors/);
    await ui.see(
      () => textOf(pi.session("work").at(-1)?.message ?? {}) === "Choose in the page.",
      "the answer completed before reload",
    );
    await idle(ui, "first");
    ui.send("/reload");
    await ui.see("load 2", "the reloaded session has installed its commands");
    assert.equal(Object.keys(rex().state.programs).length, 1);
    pane.click(20, 10);
    await ui.see("Choice received.");
    await idle(ui, "choice");
    assert.equal(textOf(pi.model.requests.at(-1).messages.at(-1)), "From the artifact “Plans”:\n\nB");
    ui.send("/rich view");
    await until(() => rex().state.focused === rex().panes[0], "a command focuses the existing viewer");
    pane.key("Escape");
    await until(() => rex().state.focused === FakeRex.PI, "Esc returns the keyboard to the chat");
    assert.match(pane.screen, /Plans .*Close/);
    pane.key("q");
    await until(
      () => DEAD(pane),
      () => "the pane closes\n" + pane.screen.slice(0, 500),
    );
    await until(
      () => rex().picture === "pi",
      () =>
        "the split closes: " + rex().picture + JSON.stringify(readLines(pi.env.FAKE_REX_LOG).map((a) => a.slice(0, 3))),
    );
    ui.send("/reload");
    await ui.see("load 3");
    const before = pi.model.requests.length;
    ui.send("Compare again.");
    await ui.see(() => pi.model.requests.length >= before + 2, "another artifact still gets a report");
    assert.match(textOf(pi.model.requests.at(-1).messages.at(-1)), /The page is ready.*No errors/s);
    assert.equal(rex().picture, "pi", "a tool call does not reopen a dismissed split");
    await idle(ui, "again");
    ui.send("/rich status");
    await ui.see(/Viewer\s+pane · Rex split/);
    assert.equal(Object.keys(rex().state.programs).length, 1);
    ui.key("Escape");
    await ui.see((view) => !view.includes("Pi Rich Content · Status"), "status closes");
    ui.send("/rich view");
    const again = await launch();
    await ui.exit();
    await until(() => DEAD(again) && rex().picture === "pi", "the viewer ended with Pi");
  },
);

test(
  "the shortcut puts the form away across reload, then brings back the same entries and position",
  { timeout: 45000 },
  async (t) => {
    const respond = ({ messages }) => {
      const last = messages.at(-1);
      if (last.role === "tool") return "Please fill in.";
      if (textOf(last).startsWith("From the artifact")) return "Received the form.";
      return {
        tool: "artifact",
        args: {
          title: "Plans",
          html: `<body style="height:3000px">
      <input id=box style="position:fixed;inset:0;width:100%">
      <script>
      let freezes=0;
      document.addEventListener('freeze',()=>freezes++);
      box.oninput=()=>{scrollTo(0,500);alert("Typed "+box.value)};
      box.onkeydown=e=>{if(e.key==="Enter")artifact.send([box.value,scrollY,freezes].join(":"))};
      </script>`,
        },
      };
    };
    const { ui, pi, rex, launch } = await inRex(t, { respond });
    ui.send("Choose.");
    const pane = await launch();
    await ui.see("Please fill in.");
    await idle(ui, "before");
    const block = rex().panes[0];
    pane.click(20, 10);
    pane.type("a");
    await pane.see("Typed a");
    // Rex gives a pane the keyboard with the click; this one only hears of commands.
    writeFileSync(pi.env.FAKE_REX_STATE, JSON.stringify({ ...rex().state, focused: block }));
    pane.type(TOGGLE);
    await until(() => DEAD(pane) && !rex().panes.length, "hidden without leaving a detached pane");
    assert.equal(rex().picture, "pi");
    ui.send("/reload");
    await ui.see("load 2");
    assert.equal(rex().picture, "pi");
    ui.type(TOGGLE);
    const back = await launch();
    assert.notEqual(rex().panes[0], block);
    assert.equal(rex().state.focused, rex().panes[0], "the keyboard follows the viewer");
    back.key("Enter");
    await ui.see("Received the form.");
    assert.match(textOf(pi.model.requests.at(-1).messages.at(-1)), /a:500:1$/);
    assert.equal(Object.keys(rex().state.programs).length, 2);
    await idle(ui, "after");
    ui.type(TOGGLE);
    await until(() => rex().picture === "pi", "away again");
    await ui.exit();
    await until(() => DEAD(back) && !rex().panes.length, "no hidden pane survives");
  },
);

test(
  "the shortcut and title button move a live form, its scroll and keyboard without a reload or freeze",
  { timeout: 45_000 },
  async (t) => {
    const respond = ({ messages }) => {
      const last = messages.at(-1);
      if (last.role === "tool") return "Fill in the form.";
      if (textOf(last).startsWith("From the artifact")) return "Form received.";
      return {
        tool: "artifact",
        args: {
          title: "Plans",
          html: `<body style="height:3000px">
      <input id=box style="position:fixed;inset:0;width:100%">
      <script>
      const started = performance.timeOrigin;
      let freezes=0;
      document.addEventListener("freeze",()=>freezes++);
      box.oninput=()=>{scrollTo(0,500);alert("Typed "+box.value+" at "+started)};
      box.onkeydown=e=>{if(e.key==="Enter")artifact.send([box.value,scrollY,freezes,started].join(":"))};
      </script>`,
        },
      };
    };
    const { ui, pi, rex, launch, place } = await inRex(t, { respond, mode: "fullscreen", columns: 180 });
    ui.send("Start");
    const pane = await launch();
    await ui.see("Fill in the form.");
    await idle(ui, "ready");
    pane.click(20, 10);
    pane.type("a");
    const origin = /Typed a at ([\d.]+)/.exec(await pane.see(/Typed a at [\d.]+/))[1];
    place("left", 0.35);
    writeFileSync(pi.env.FAKE_REX_STATE, JSON.stringify({ ...rex().state, focused: rex().panes[0] }));
    pane.type(MOVE);
    await ui.see(/Plans .*Pane .*Close/, "the form moved inside Pi", 7000);
    await until(() => DEAD(pane) && rex().picture === "pi", "no old screen");
    ui.type("b");
    await ui.see("Typed ab", "the same field has the keyboard", 5000);
    ui.clickOn("Pane");
    const back = await launch("Plans", "Viewer | pi");
    assert.equal(rex().shares.Viewer, 0.35, "it stands where the user had put it");
    await ui.see((view) => !/Plans .*Close/.test(view), "the dock gave its space back");
    assert.equal(rex().state.focused, rex().panes[0]);
    back.key("Enter");
    await ui.see("Form received.");
    assert.equal(textOf(pi.model.requests.at(-1).messages.at(-1)).split("\n").at(-1), `ab:500:0:${origin}`);
    await ui.exit();
    await until(() => DEAD(back), "Pi and the viewer closed");
  },
);

test(
  "resuming leaves a closed viewer closed; an already open pane follows Pi's theme",
  { timeout: 45000 },
  async (t) => {
    const { ui, pi, launch, rex, start } = await inRex(t);
    ui.send("Choose.");
    const pane = await launch();
    await ui.see(
      () => textOf(pi.session("work").at(-1)?.message ?? {}) === "Choose in the page.",
      "the answer is committed",
    );
    await idle(ui, "before-theme");
    const bar = () => pane.ansi.split("\n")[0];
    const dark = bar();
    assert.match(dark, /Plans/);
    ui.send("/fixture-light");
    await ui.see("Theme now light");
    await pane.see(() => bar() !== dark && bar().includes("Plans"), "the pane updated the colors");
    pane.key("q");
    await until(() => DEAD(pane) && rex().picture === "pi", "the viewer is gone");
    await ui.exit();
    const before = readLines(pi.env.FAKE_REX_LOG).length;
    const resumed = start();
    await resumed.see("Choose in the page.");
    await resumed.see("▣ Plans", "an artifact survives a restart without opening a pane");
    assert.equal(readLines(pi.env.FAKE_REX_LOG).length, before, "history and repaints do not call Rex");
    resumed.send("/rich status");
    await resumed.see("Pi Rich Content · Status");
    resumed.key("Escape");
    await resumed.see((view) => !view.includes("Pi Rich Content · Status"), "the transcript is visible");
    await resumed.exit();
    assert.deepEqual(
      readLines(pi.env.FAKE_REX_LOG).slice(before),
      [["--autostart=false", "config", "check", "--json"]],
      "only status asks Rex if the pane could return",
    );
  },
);

for (const open of ["side", "off"])
  test(
    "a new artifact waits when " +
      (open === "off" ? "automatic opening is disabled" : "the user is typing in the pane"),
    { timeout: 50000 },
    async (t) => {
      let n = 0;
      const respond = ({ messages }) =>
        messages.at(-1).role === "tool"
          ? "Shown " + ++n + "."
          : {
              tool: "artifact",
              args: {
                title: n ? "Second" : "First",
                html: "<input autofocus style='position:fixed;inset:0;width:100%'><button>Save</button>",
              },
            };
      const { ui, pi, launch } = await inRex(t, { respond, open });
      ui.send("One.");
      if (open === "off") {
        await ui.see("Shown 1.");
        await idle(ui, "first");
        ui.send("/rich view");
      }
      const pane = await launch("First");
      await ui.see("Shown 1.");
      if (open === "side") {
        await idle(ui, "first");
        pane.click(20, 10);
        pane.type("my question");
      }
      ui.send("Two.");
      await ui.see("Shown 2.");
      assert.match(textOf(pi.model.requests.at(-1).messages.at(-1)), /The page is ready.*No errors/s);
      assert.match(pane.rows[0], /First .*Close/);
      await idle(ui, "second");
      ui.send("/reload");
      await ui.see("load 2");
      pane.type(TOGGLE);
      await pane.see(/Second .*Close/, "the waiting page still takes priority after reload");
      await ui.exit();
    },
  );

test("a clicked file moves into Pi and stays through a reload on either screen", { timeout: 45000 }, async (t) => {
  const { ui, pi, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 150 });
  const path = join(pi.project, "draft.html");
  writeFileSync(path, "<h1>First</h1>");
  pi.model.respond = () => "Read [draft](file://" + path + ").";
  ui.send("Show.");
  await ui.see("Read draft.");
  await idle(ui, "draft");
  ui.clickOn("draft");
  const pane = await launch("draft.html");
  for (const n of [2, 3]) {
    ui.send("/reload");
    await ui.see("load " + n);
    assert.equal(DEAD(pane), false);
    assert.equal(rex().picture, "pi | Viewer");
  }
  ui.send("/rich set viewer.place dock");
  await until(() => DEAD(pane) && rex().picture === "pi", "the setting closed the split");
  await ui.see(/draft\.html .*Close/, "the same file in the dock", 5000);
  ui.send("/reload");
  await ui.see("load 4");
  await ui.see(/draft\.html .*Close/, "the dock returns on reload", 5000);
  ui.clickOn("Close");
  await ui.exit();
});

test(
  "a gallery in a narrow Rex tab sits below the chat and keeps every quick key press",
  { timeout: 35000 },
  async (t) => {
    const { ui, pi, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 90 });
    const paths = Array.from({ length: 5 }, (_, i) => {
      const file = join(pi.project, "test-" + (i + 1) + ".png");
      writeFileSync(file, noisePng(40 + i, 30));
      return file;
    });
    paste(ui, paths.join("\n"));
    await ui.see("[Image #5]");
    ui.clickOn("[Image #5]");
    const pane = await launch("test-5.png");
    assert.equal(rex().picture, "pi / Viewer");
    await pane.see(/5\/5/);
    pane.key("C-p", "C-p", "C-p");
    await pane.see(/test-2\.png.*2\/5/, "three steps from the last item");
    pane.clickOn("Close");
    await until(() => DEAD(pane), "the viewer closed");
  },
);

test(
  "the last move while the pane opens wins, and moving a hidden viewer brings it back",
  { timeout: 45_000 },
  async (t) => {
    const { ui, pi, rex, launch, saved } = await inRex(t, { mode: "fullscreen", columns: 180 });
    ui.send("Choose.");
    await ui.see(() => rex().picture === "pi | Viewer", "the pane is still opening");
    ui.type(MOVE.repeat(5));
    const { command } = Object.values(rex().state.programs).at(-1);
    const pane = Terminal.start(t, { command, env: pi.env, cwd: pi.project, columns: 90, rows: 36 });
    await ui.see(/Plans .*Pane .*Close/, "the form moved inside Pi");
    await until(() => DEAD(pane) && rex().picture === "pi", "only the dock is left");
    await ui.see("Choose in the page.");
    await idle(ui, "moves");
    ui.type(TOGGLE);
    await ui.see((view) => !/Plans .*Close/.test(view), "the viewer is hidden");
    ui.type(MOVE);
    const back = await launch();
    assert.equal(rex().state.focused, FakeRex.PI);
    back.click(20, 10);
    await ui.see("Choice received.");
    await idle(ui, "mixed");
    ui.type(TOGGLE + MOVE + TOGGLE);
    await until(() => DEAD(back) && !saved() && !/Plans .*Close/.test(ui.screen), "the last key hid the dock");
    ui.type(TOGGLE);
    await ui.see(/Plans .*Pane .*Close/, "the hidden page comes back inside Pi");
    await ui.exit();
  },
);

for (const where of ["pane", "dock"])
  test(`clicking another file while hidden creates its stage on the new ${where}`, { timeout: 35_000 }, async (t) => {
    const { ui, pi, rex, launch } = await inRex(t, { mode: "fullscreen", columns: 170 });
    if (where === "dock") {
      ui.type(MOVE);
      await ui.see("next viewer will prefer the dock");
    }
    const files = ["one.html", "two.html"].map((name) => {
      const file = join(pi.project, name);
      writeFileSync(file, "<h1>" + name + "</h1>");
      return file;
    });
    paste(ui, files.join("\n"));
    await ui.see("[File #2]");
    ui.clickOn("[File #1]");
    const first = where === "dock" ? ui : await launch("one.html");
    await first.see((view) => /one\.html .*Close/.test(view) && view.includes("\u{10eeee}"), "first page");
    ui.type(TOGGLE);
    if (first === ui) await ui.see((view) => !/one\.html .*Close/.test(view), "the first viewer is hidden");
    else await until(() => DEAD(first) && !rex().panes.length, "the first pane is gone");
    ui.clickOn("[File #2]");
    const second = where === "dock" ? ui : await launch("two.html");
    await second.see((view) => /two\.html .*Close/.test(view) && view.includes("\u{10eeee}"), "second page", 5000);
    second.clickOn("Close");
    if (second === ui) await ui.see((view) => !/two\.html .*Close/.test(view), "closed");
    else await until(() => DEAD(second), "the second pane is gone");
    ui.key("C-c");
    await ui.exit();
  });

test(
  "a viewer moved into Pi stands beside the chat once Rex has widened it, and covers it only without room",
  {
    timeout: 35_000,
  },
  async (t) => {
    const { ui, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 160 });
    const beside = (view) => /│ Plans .*Close/.test(view) && view.includes("Choose in the page.");
    const covers = (view) => /Plans .*Close/.test(view) && !view.includes("Choose in the page.");
    ui.send("Compare.");
    const pane = await launch("Plans");
    await ui.see("Choose in the page.");
    // Rex gives the chat the columns the panes leave it, and that takes a moment.
    ui.resize(80, 48);
    await idle(ui, "split");
    ui.type(MOVE);
    await until(() => DEAD(pane) && rex().picture === "pi", "the pane closed");
    ui.resize(160, 48);
    await ui.see(beside, "the page beside the chat", 5000);
    ui.type(MOVE);
    await launch("Plans");
    ui.resize(80, 48);
    await idle(ui, "again");
    ui.type(MOVE);
    await ui.see(covers, "the page over a chat that stays narrow", 5000);
    ui.resize(160, 48);
    await ui.see(beside, "and beside it with room for both", 5000);
    ui.clickOn("Close");
    await ui.see((view) => !/Plans .*Close/.test(view), "the viewer closes");
    await ui.exit();
  },
);

test(
  "a viewer hidden on the Mac comes back over the chat on a phone, and in a pane on the Mac again",
  {
    timeout: 35_000,
  },
  async (t) => {
    const { ui, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 160 });
    const shown = (view) => /Plans .*Close/.test(view);
    ui.send("Compare.");
    const pane = await launch("Plans");
    await ui.see("Choose in the page.");
    ui.type(TOGGLE);
    await until(() => DEAD(pane) && rex().picture === "pi", "hidden");
    ui.resize(40, 24);
    await idle(ui, "phone");
    ui.type(TOGGLE);
    await ui.see(shown, "the page on the whole screen of the phone", 5000);
    assert.equal(rex().picture, "pi", "and no split of so small a window");
    ui.type(TOGGLE);
    await ui.see((view) => !shown(view), "hidden again", 5000);
    ui.resize(160, 48);
    await idle(ui, "mac");
    ui.type(TOGGLE);
    await launch("Plans");
    await ui.exit();
  },
);

test("a dock steps aside for a narrow chat and returns without a new command", { timeout: 35_000 }, async (t) => {
  const { ui, pi, rex } = await inRex(t, { mode: "fullscreen", columns: 160 });
  ui.type(MOVE);
  await ui.see("next viewer will prefer the dock");
  const saved = () => readJson(join(pi.agentDir, "pi-rich-content/config.json")).viewer?.place;
  assert.equal(saved(), "dock");
  ui.send("Compare.");
  await ui.see(/Plans .*Close/);
  await ui.see("Choose in the page.");
  await idle(ui, "narrow");
  ui.resize(50, 28);
  await ui.see((view) => !/Plans .*Close/.test(view) && !view.includes("│"), "the whole width belongs to the chat");
  ui.type("type here");
  await ui.see("type here");
  ui.resize(160, 48);
  await ui.see(/Plans .*Close/, "the previous dock comes back", 5000);
  assert.equal(rex().picture, "pi");
  ui.type(" again");
  await ui.see("type here again");
  ui.clickOn("Close");
  await ui.see((view) => !/Plans .*Close/.test(view), "the viewer closes");
  ui.key("C-c");
  await ui.exit();
});

test(
  "a page whose dock went with fullscreen mode returns with that mode, or opens in a pane when asked for",
  { timeout: 35_000 },
  async (t) => {
    const { ui, launch, rex } = await inRex(t, { mode: "fullscreen", columns: 160 });
    const change = async (mode) => {
      ui.send("/settings");
      await ui.see("Type to search");
      ui.type("tui");
      await ui.see(/→ TUI mode/);
      ui.key("Enter");
      await ui.see(new RegExp(`→ TUI mode +${mode}`));
      ui.key("Escape");
      // A key right behind Escape would arrive as one with Alt.
      await ui.see((view) => !view.includes("Type to search"), "the settings are closed");
    };
    ui.type(MOVE);
    await ui.see("next viewer will prefer the dock");
    ui.send("Compare.");
    await ui.see("Choose in the page.");
    await ui.see(/Plans .*Close/);
    await idle(ui, "docked");
    await change("regular");
    await change("fullscreen");
    await ui.see(/Plans .*Close/, "nobody has hidden it");
    await change("regular");
    ui.type(TOGGLE);
    await launch();
    assert.equal(rex().state.focused, rex().panes[0]);
    assert.doesNotMatch(ui.screen, /could not bring the viewer back/);
    await ui.exit();
  },
);

test("the next click retries a split that was refused once", { timeout: 40000 }, async (t) => {
  const { ui, pi, launch } = await inRex(t, { mode: "fullscreen", columns: 150 });
  pi.program(
    "rex",
    `#!/bin/sh\nif ! test -f "$HOME/tried"; then touch "$HOME/tried"; exit 1; fi\nexec '${process.execPath}' '${REX}' "$@"\n`,
  );
  const file = join(pi.project, "draft.html");
  writeFileSync(file, "<h1>Plan</h1>");
  paste(ui, file);
  await ui.see("[File #1]");
  ui.clickOn("[File #1]");
  await ui.see(/draft\.html .*Close/, "the fallback dock");
  ui.type(process.platform === "darwin" ? "\x1b[115;6u" : "\x1b[115;7u");
  await until(
    () => readJson(join(pi.agentDir, "pi-rich-content/config.json")).input?.mode === "source",
    "the input setting changed",
  );
  ui.type("check");
  await ui.see("check");
  assert.match(ui.screen, /draft\.html .*Close/, "changing the editor keeps the fallback viewer");
  ui.clickOn("Close");
  await ui.see((view) => !/draft\.html .*Close/.test(view), "the dock closes");
  ui.clickOn("[File #1]");
  const pane = await launch("draft.html");
  pane.key("q");
  await until(() => DEAD(pane), "the pane closed");
});

for (const mode of ["fullscreen", "regular"]) {
  test(`a zoomed Rex chat in ${mode} Pi never opens an artifact behind it`, { timeout: 35_000 }, async (t) => {
    const { ui, pi, rex, launch } = await inRex(t, { mode, columns: 150 });
    writeFileSync(pi.env.FAKE_REX_STATE, JSON.stringify({ ...rex().state, zoomed: FakeRex.PI }));
    ui.send("Compare.");
    await ui.see(
      (view) => rex().panes.length > 0 || view.includes("Choose in the page."),
      "the viewer chose its place",
    );
    assert.equal(rex().picture, "pi");
    assert.equal(rex().state.zoomed, FakeRex.PI);
    if (mode === "fullscreen") await ui.see(/Plans .*Close/, "in the zoomed chat");
    else {
      assert.match(textOf(pi.model.requests.at(-1).messages.at(-1)), /The page is ready/);
      await idle(ui, "zoom");
      ui.type(TOGGLE);
      await launch();
      assert.equal(rex().state.zoomed, undefined, "an explicit open ends the zoom");
    }
    await ui.exit();
  });
}

test("a crashed viewer is reported and the next model call can open a replacement", { timeout: 45000 }, async (t) => {
  const { ui, launch, rex } = await inRex(t);
  ui.send("Show.");
  const pane = await launch();
  await ui.see("Choose in the page.");
  process.kill(Number(pane.tmux("display-message", "-p", "-t", "pi:0.0", "#{pane_pid}")), "SIGKILL");
  await ui.see("viewer stopped unexpectedly");
  await until(() => rex().picture === "pi", "the crashed viewer disappeared");
  ui.send("Show again.");
  const again = await launch();
  await ui.see((view) => view.split("Choose in the page.").length >= 3, "the second page");
  await ui.exit();
  await until(() => DEAD(again), "the replacement ended");
});

test("opening an artifact during a report moves the check to the visible pane", { timeout: 40000 }, async (t) => {
  const { ui, pi, launch } = await inRex(t, { open: "off" });
  ui.send("Compare.");
  await ui.see("Rendering the page");
  ui.send("/rich view");
  await launch();
  await ui.see("Choose in the page.");
  const report = textOf(pi.model.requests[1].messages.at(-1));
  assert.match(report, /beside the chat/);
  assert.match(report, /No errors/);
  await ui.exit();
});

test("over SSH an unseen check never claims a window is visible on the remote Mac", { timeout: 30000 }, async (t) => {
  const pi = await richPi(t, {
    env: { TERM_PROGRAM: "Apple_Terminal", PI_IMAGE_PROTOCOL: "none", SSH_CONNECTION: "192.0.2.1 1234 192.0.2.2 22" },
    respond: answer,
    files: { "pi-rich-content/config.json": { schema: 4, artifacts: { libraries: false, picture: false } } },
  });
  const ui = pi.terminal(t, { args: ["--no-builtin-tools"] });
  await ui.see("Fixture ready");
  ui.send("Show.");
  await ui.see("Choose in the page.");
  const result = textOf(pi.model.requests[1].messages.at(-1));
  assert.match(result, /over SSH/);
  assert.match(result, /No errors\.[\s\S]*Text on the page:\s+B/);
  await ui.exit();
});

test("the separate viewer exits even when Pi cannot run a shutdown hook", { timeout: 35_000 }, async (t) => {
  const { ui, launch, rex } = await inRex(t);
  ui.send("Compare.");
  const pane = await launch();
  assert.equal(rex().picture, "pi | Viewer");
  process.kill(Number(ui.tmux("display-message", "-p", "-t", "pi:0.0", "#{pane_pid}")), "SIGKILL");
  await until(() => DEAD(pane), "the socket closes with Pi and its viewer ends");
});

test(
  "Show images off keeps the first report hidden but /rich view opens a private window",
  { timeout: 40_000 },
  async (t) => {
    const pi = await richPi(t, {
      env: graphics,
      settings: { terminal: { showImages: false } },
      files: {
        "pi-rich-content/config.json": {
          schema: 4,
          viewer: { place: "window" },
          artifacts: { picture: false, libraries: false },
        },
      },
      respond: answer,
    });
    pi.env.NODE_OPTIONS += " --import=" + new URL("../support/headless.mjs", import.meta.url).href;
    const ui = pi.terminal(t, { session: "manual", args: ["--no-builtin-tools"] });
    await ui.see("Fixture ready");
    ui.send("Compare.");
    await ui.see("Choose in the page.");
    assert.match(textOf(pi.model.requests[1].messages.at(-1)), /The page is ready/);
    await idle(ui, "hidden");
    ui.send("/rich view");
    if (process.platform === "linux") await ui.see(/No local desktop/);
    else {
      ui.send("Compare once more.");
      await ui.see(() => pi.model.requests.length >= 4, "the next report sees the manually opened window");
      assert.match(textOf(pi.model.requests[3].messages.at(-1)), /private browser window/);
      await idle(ui, "visible");
    }
    assert.doesNotMatch(ui.screen, /Plans .*Close|Turn on .*Show images/);
    await ui.exit();
  },
);

test(
  "without terminal pictures the real Pi shows a private window, or reports a missing desktop, and describes the page",
  { timeout: 40_000 },
  async (t) => {
    const pi = await richPi(t, {
      env: { TERM_PROGRAM: "Apple_Terminal", PI_IMAGE_PROTOCOL: "none" },
      respond: answer,
      files: { "pi-rich-content/config.json": { schema: 4, artifacts: { picture: false, libraries: false } } },
    });
    pi.env.NODE_OPTIONS += " --import=" + new URL("../support/headless.mjs", import.meta.url).href;
    const ui = pi.terminal(t, { session: "window", args: ["--no-builtin-tools"] });
    await ui.see("Fixture ready");
    ui.send("Compare.");
    await ui.see("Choose in the page.");
    const result = textOf(pi.model.requests[1].messages.at(-1));
    assert.match(result, process.platform === "linux" ? /no graphical display/ : /private browser window/);
    assert.match(result, /No errors\.[\s\S]*Text on the page:\s+B/);
    assert.doesNotMatch(ui.screen, /Plans .*Close/);
    await ui.exit();
  },
);

for (const columns of [176, 90])
  test(
    "tmux inside Rex uses the available space and leaves focus in Pi at " + columns + " columns",
    { timeout: 35_000 },
    async (t) => {
      const pi = await richPi(t, { env: { TERM_PROGRAM: "tmux", REX_BLOCK: FakeRex.PI }, respond: answer });
      const outer = Terminal.start(t, {
        command: [process.execPath, "-e", "process.stdin.resume()"],
        env: pi.env,
        cwd: pi.project,
        columns,
      });
      const state = (format, target = "pi:0.0") => outer.tmux("display-message", "-p", "-t", target, format).trim();
      outer.tmux("set-option", "-g", "allow-passthrough", "on");
      Object.assign(pi.env, {
        TMUX: state("#{socket_path},#{pid},0"),
        TMUX_PANE: state("#{pane_id}"),
        TERM: "tmux-256color",
      });
      const ui = pi.terminal(t, { mode: "regular", args: ["--no-builtin-tools"] });
      await ui.see("Fixture ready");
      ui.send("Compare.");
      await ui.see("Choose in the page.");
      assert.equal(state("#{window_panes}"), "2", ui.screen);
      assert.equal(state("#{pane_active}"), "1");
      assert.equal(Number(state("#{pane_width}")) === columns, columns < 96, "narrow splits go below");
      await until(() => {
        const view = outer.tmux("capture-pane", "-p", "-t", "pi:0.1");
        return /Plans .*Close/.test(view) && view.includes("\u{10eeee}");
      }, "the pane displays the title and the picture");
      assert.match(textOf(pi.model.requests[1].messages.at(-1)), /beside the chat/);
      const viewer = state("#{pane_id}", "pi:0.1");
      ui.type(TOGGLE);
      await until(
        () => state("#{window_panes}") === "1" && state("#{session_windows}") === "1",
        "hiding leaves no extra tmux window",
      );
      ui.type(TOGGLE);
      await until(() => state("#{window_panes}") === "2" && state("#{session_windows}") === "1", "the viewer is back");
      assert.notEqual(state("#{pane_id}", "pi:0.1"), viewer);
      assert.equal(Number(state("#{pane_width}")) === columns, columns < 96);
      await ui.exit();
      await until(() => state("#{window_panes}") === "1", "the split is gone");
    },
  );
