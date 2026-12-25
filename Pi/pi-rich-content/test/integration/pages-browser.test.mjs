import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Chrome } from "../../src/browser/chrome.ts";
import { pageInput } from "../../src/browser/page-keys.ts";
import { abandonedFolders, sweepAbandoned } from "../../src/files/temporary.ts";
import { tui } from "../support/host.mjs";
import { fixture, cell, at } from "../support/pages.mjs";
test("typing, dragging, the wheel and a yes-or-no question reach the page", async (t) => {
  const f = fixture(t);
  const page = await f.open(
    "form.html",
    `<!doctype html><style>body{margin:0;height:3000px}</style>
    <input id=name style="position:absolute;top:0;left:0;width:300px;height:40px"><input id=range type=range min=0 max=100 value=0 style="position:absolute;top:60px;left:0;width:400px;margin:0">
    <button style="position:fixed;top:100px;left:0;width:100px;height:40px" onclick="state.textContent = confirm('Delete 14 builds?') ? 'deleted' : 'kept'">Delete</button>
    <p id=state style="position:fixed;top:200px">none</p><p id=out style="position:fixed;top:240px"></p>
    <script>const show = () => { out.textContent = name1.value + '|' + range.value + '|' + scrollY; }; const name1 = document.getElementById('name'); addEventListener('input', show); addEventListener('scroll', show);</script>`,
  );
  await f.click(page, 100, 20);
  await page.controls.input({ kind: "text", text: "中文 é" });
  const { x, y } = await page.controls.press(at(4, 70), cell, 1);
  for (const to of [100, 200, 300]) await page.controls.move(at(to, y), 1);
  await page.controls.release(at(300, y), 1, true);
  assert.ok(x < 12);
  await page.controls.wheel(at(300, 300), 0, 500);
  await until(async () => /中文 é\|7\d\|[1-9]/.test(await f.text(page)), "the page got text, a drag and the wheel");
  const pressed = page.controls.press(at(50, 120), cell, 1).then((point) => page.controls.release(point, 1));
  await until(() => page.question !== undefined, "the page asks");
  assert.equal(page.question, "Delete 14 builds?");
  await page.answer(true);
  await pressed;
  await until(async () => /deleted/.test(await f.text(page)), "the answer arrived");
});

test("keys edit, move and press as in a browser, and one the page has no use for never comes back to macOS, which would beep", async (t) => {
  const f = fixture(t),
    sent = [],
    call = Chrome.prototype.call;
  t.mock.method(Chrome.prototype, "call", function (method, params, ...rest) {
    if (method === "Input.dispatchKeyEvent") sent.push(params);
    return call.call(this, method, params, ...rest);
  });
  const page = await f.open(
    "keys.html",
    `<!doctype html><style>body{margin:0;height:4000px} .fixed{position:fixed;left:0}</style>
    <textarea id=area class=fixed style="top:0;width:300px;height:80px"></textarea><input id=box class=fixed type=checkbox style="top:100px"><button id=go class=fixed style="top:140px" onclick="presses++">Go</button>
    <p id=out class=fixed style="top:200px"></p>
    <script>let presses = 0; for (const type of ["keyup","input","scroll","click"]) addEventListener(type, () => { out.textContent = JSON.stringify([area.value, String(getSelection()), box.checked, presses, document.activeElement.id, scrollY > 0]); });</script>`,
  );
  const key = async (...keys) => {
    for (const data of keys) {
      const input = pageInput(tui, data);
      await page.controls.input(input);
      if (input.kind === "key") await page.controls.input({ ...input, event: "up" });
    }
    await until(
      async () =>
        (await f.text(page)).includes("[") && (keys[0] !== "\x1b[6~" || (await f.text(page)).includes("true]")),
      "key result",
    );
    return JSON.parse((await f.text(page)).match(/\[".*\]/)[0]);
  };
  await f.click(page, 100, 20);
  assert.equal(
    (await key("a", "b", "\r", "c", "\x1b[D", "X", "\x1b[H", "Y", "\x1b[F", "\x7f", "\x1b[A", "Z"))[0],
    "abZ\nYX",
  );
  assert.equal((await key("\x1b[H", "\x1b[1;2C", "\x1b[1;2C"))[1], "ab", "Shift and an arrow select");
  assert.deepEqual(
    (await key("\t", " ", "\t", "\r", " ")).slice(2, 5),
    [true, 2, "go"],
    "Tab moves on, Space ticks, Enter and Space press",
  );
  await page.controls.press(at(600, 400), cell, 1).then((point) => page.controls.release(point, 1));
  assert.equal((await key("\x1b[6~"))[5], true, "Page Down scrolls");
  await key("q", "\x1b[C", "\x1bOP", "\x1b", "\x1b[120;5u", "中");
  assert.ok(sent.length > 40);
  assert.deepEqual(
    sent.filter((params) => "nativeVirtualKeyCode" in params),
    [],
  );
});

test("a picture is taken even while the page gets a new size and a new document", async (t) => {
  const f = fixture(t);
  const page = await f.open("busy.html", "<!doctype html><p>first");
  let previous = 800;
  for (let round = 0; round < 6; round++) {
    const picture = page.picture();

    f.write("busy.html", `<!doctype html><p>round ${round}`);
    const changes = [page.resize(700 + round, 500), page.refresh()];
    const data = Buffer.from(await picture, "base64");
    assert.equal(data.readUInt32BE(16), previous, "the picture belongs to the size requested before the change");
    previous = 700 + round;
    await Promise.all(changes);
    assert.match(await f.text(page), new RegExp(`round ${round}`));
  }
  assert.equal(Buffer.from(await page.picture(), "base64").readUInt32BE(16), previous);
});

test("a running animation keeps delivering distinct pictures after Chrome fills its in-flight slots", async (t) => {
  const f = fixture(t);
  const page = await f.open(
    "moving.html",
    "<!doctype html><style>div{width:90px;height:90px;background:#f80;animation:x 1s infinite alternate linear}@keyframes x{to{transform:translateX(500px)}}</style><div></div>",
  );
  const pictures = new Set();
  await page.show({ widthPx: 800, heightPx: 600 }, (png) => {
    pictures.add(png);
    return 0;
  });
  await until(() => pictures.size >= 6, "Chrome receives the receipts and sends more animation frames");
});

test("a page that asks a question holds nothing up: it is loaded again and closed all the same", async (t) => {
  const f = fixture(t);
  const html =
    "<!doctype html><button style='position:fixed;left:0;top:0;width:200px;height:40px' onclick='localStorage.asked = 1; while (confirm(\"Again?\"));'>Ask</button><p>first";
  const page = await f.open("ask.html", html);
  const ask = async () => {
    void page.controls
      .press(at(50, 20), cell, 1)
      .then((point) => page.controls.release(point, 1))
      .catch(() => undefined);
    await until(() => page.question !== undefined, "the page asks");
  };
  await ask();
  await assert.rejects(page.describe(), /waits for an answer/);
  f.write("ask.html", html.replace("first", "second"));
  const calls = t.mock.method(Chrome.prototype, "call");
  const refusedBefore = (method) => {
    const steps = calls.mock.calls.map(({ arguments: [name] }) => name);
    const refusal = steps.indexOf("Page.handleJavaScriptDialog");
    assert.ok(refusal >= 0 && refusal < steps.indexOf(method), steps.join(", "));
    assert.equal(calls.mock.calls[refusal].arguments[1].accept, false);
  };
  await page.refresh();
  refusedBefore("Page.navigate");
  assert.equal(page.waiting, false);
  assert.match(await f.text(page), /second/);
  await ask();
  calls.mock.resetCalls();
  await f.browser.dispose();
  refusedBefore("Target.closeTarget");
  assert.ok(page.closed);
  const [state] = readdirSync(join(f.directory, "state"));
  assert.equal(readFileSync(join(f.directory, "state", state), "utf8"), '{"asked":"1"}', "with what it stored");
});

test("what a page stores is there in the next session, but never in another page", async (t) => {
  const f = fixture(t);
  const html =
    "<!doctype html><p id=out></p><script>localStorage.visits = Number(localStorage.visits ?? 0) + 1; out.textContent = 'visit ' + localStorage.visits;</script>";
  assert.match(await f.text(await f.open("a.html", html)), /visit 1/);
  await f.browser.dispose();
  const again = fixture(t, { stateFolder: join(f.directory, "state") });
  const page = await again.browser.page(join(f.directory, "a.html"));
  await page.refresh();
  assert.match(await again.text(page), /visit 2/);
  assert.match(await again.text(await again.open("b.html", html)), /visit 1/);
  // It saves into the first folder, which is removed right after this.
  await again.browser.dispose();
});

test("a page is loaded again only when its file changed, and keeps what the user did until then", async (t) => {
  const f = fixture(t);
  const page = await f.open(
    "a.html",
    "<!doctype html><button style='position:absolute;left:0;top:0;width:200px;height:40px' onclick=\"this.textContent += '!'\">Go</button>",
  );
  await f.click(page, 50, 20);
  assert.equal(await f.browser.page(page.file), page);
  assert.equal(await page.refresh(), false);
  assert.match(await f.text(page), /Go!/);
  f.write("a.html", "<!doctype html><p>Second version");
  assert.equal(await page.stale(), true);
  assert.deepEqual(await Promise.all([page.refresh(), page.refresh()]), [true, true], "one load for both");
  assert.match(await f.text(page), /Second version/);
  assert.deepEqual(page.problems, []);
});

test("a page stuck in a loop is reported, and works again once its file is fixed", { timeout: 60_000 }, async (t) => {
  const f = fixture(t);
  const file = f.write("loop.html", "<!doctype html><p>before<script>while (true) {}</script>");
  const page = await f.browser.page(file);
  await page.resize(800, 600);
  await assert.rejects(page.refresh(), /does not respond/);
  assert.ok(
    page.problems.some((problem) => /endless loop/.test(problem)),
    page.problems.join("\n"),
  );
  assert.equal(page.closed, true);
  const calls = t.mock.method(Chrome.prototype, "call");
  const again = await f.browser.page(file);
  assert.equal(again, page, "the same file is not waited for once more");
  await assert.rejects(again.resize(700, 600), /does not respond/);
  assert.equal(calls.mock.callCount(), 0, "the stalled renderer is never consulted again");
  assert.notEqual(await f.browser.page(file, true), page, "unless the user asks for it");
  f.write("loop.html", "<!doctype html><p>fixed");
  const fixed = await f.browser.page(file);
  await fixed.refresh();
  assert.match(await f.text(fixed), /fixed/);
});

test("after Chrome crashes the next look at a page starts a new one", async (t) => {
  const f = fixture(t);
  const launched = t.mock.method(Chrome, "launch");
  const page = await f.open("a.html", "<!doctype html><p>Hello");
  const chrome = await launched.mock.calls[0].result;
  const { processInfo } = await chrome.call("SystemInfo.getProcessInfo");
  const pid = processInfo.find((item) => item.type === "browser")?.id;
  assert.ok(pid > 1 && pid !== process.pid);
  process.kill(pid, "SIGKILL");
  await until(() => page.closed, "the page notices");
  assert.ok(f.log.some(([name, value]) => name === "notice" && /stopped/.test(value)));
  assert.match(await f.text(await f.open("a.html")), /Hello/);
});

test("Chrome ends with the Pi that started it, and the next start removes its profile", async (t) => {
  // Another Pi can sweep a shared temp folder as soon as the owner dies.
  const folder = tempDir(t);
  const source = new URL("../../src/browser/chrome.ts", import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      "--import",
      fileURLToPath(new URL("../../../../scripts/pi/register.mjs", import.meta.url)),
      "--input-type=module",
      "-e",
      `const {Chrome}=await import(${JSON.stringify(source)});
 const browser=await Chrome.launch({scale:1,hosts:[]});
 const {processInfo}=await browser.call("SystemInfo.getProcessInfo");
 const pid=processInfo.find(item=>item.type==="browser").id;
 process.send({pid,downloads:browser.downloads});`,
    ],
    { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...process.env, TMPDIR: folder } },
  );
  t.after(() => child.kill("SIGKILL"));
  const { pid, downloads } = await new Promise((resolve, reject) => {
    child.once("message", resolve);
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error("launcher exited before Chrome was ready: " + code)));
  });
  assert.ok(pid > 1 && pid !== process.pid && pid !== child.pid);
  const profile = dirname(downloads);
  assert.equal(readFileSync(join(profile, ".owner-pid"), "utf8").trim(), String(child.pid));
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
  await until(
    () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
        return true;
      }
    },
    "Chrome is gone",
    { timeoutMs: 10000 },
  );
  assert.deepEqual(abandonedFolders(folder), [profile]);
  sweepAbandoned(folder);
  assert.equal(existsSync(profile), false);
});

test("it writes nothing of the user's browser", async () => {
  const chrome = await Chrome.launch({ scale: 1, hosts: [] });
  const { product } = await chrome.call("Browser.getVersion");
  assert.match(product, /Chrome/);
  await chrome.close();
  await chrome.close();
  assert.equal(chrome.running, false);
  await assert.rejects(chrome.call("Browser.getVersion"), /ended/);
  assert.ok(!existsSync(join(homedir(), "Library", "Application Support", "pi-rich-page")));
});
