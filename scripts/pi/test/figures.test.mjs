import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import xterm from "@xterm/headless";
import { checkFigures, drawFigures } from "../figures/draw.mjs";
import { readGraphics } from "../figures/graphics.mjs";
import { pngOf, sizeOf, withFewColors } from "../figures/png.mjs";
import { renderFigure, validateSvg } from "../figures/render.mjs";
import { screenPage } from "../figures/screen-page.mjs";
import { measureText, wrapText } from "../figures/text.mjs";
import { tempDir, writeFiles } from "./support.mjs";

const DRAW = fileURLToPath(new URL("../figures/draw.mjs", import.meta.url));
/** The outline and the colors of Orbit's mark, as the file on the front page has them. */
const markOf = (theme) =>
  readFileSync(new URL(`../../../assets/orbit.${theme}.svg`, import.meta.url), "utf8").match(
    /<stop [^>]+>| d="[^"]+"/g,
  );

function sampleTool(t) {
  return writeFiles(tempDir(t), {
    "package.json": { name: "@orbit-labs-ai/pi-sample", version: "0.0.1" },
    "docs/figures.mjs": `export const figures = [
  {
    id: "flow",
    width: 840,
    height: 300,
    title: { en: "Input becomes a structured view & stays local", zh: "输入经本地处理后直接呈现" },
    subtitle: { en: "One description draws both languages and themes", zh: "一份描述同时生成中英双语与浅深两套配色" },
    render({ arrow, banner, chip, windowFrame }) {
      return [
        windowFrame({ x: 32, y: 104, width: 320, height: 132, title: "/login" }),
        chip({ x: 48, cy: 170, value: "[PDF #1]" }),
        arrow({ from: [362, 170], to: [430, 170], label: { en: "click", zh: "点击" } }),
        banner({ x: 440, y: 140, width: 260, title: "Pi · harbor", body: { en: "Ready for input", zh: "等待你的输入" } }),
      ];
    },
  },
];
`,
  });
}

test("drawFigures generates bilingual light and dark SVGs that pass static safety checks", async (t) => {
  const dir = sampleTool(t);
  const { written } = await drawFigures(dir);
  assert.equal(written.length, 4);

  const enLight = readFileSync(join(dir, "assets", "flow.en.light.svg"), "utf8");
  const enDark = readFileSync(join(dir, "assets", "flow.en.dark.svg"), "utf8");
  const zhLight = readFileSync(join(dir, "assets", "flow.zh-CN.light.svg"), "utf8");
  const zhDark = readFileSync(join(dir, "assets", "flow.zh-CN.dark.svg"), "utf8");

  assert.match(enLight, /lang="en"/);
  assert.match(enLight, /Input becomes a structured view &amp; stays local/);
  assert.match(zhLight, /lang="zh-CN"/);
  assert.match(zhLight, /输入经本地处理后直接呈现/);
  assert.notEqual(enLight, enDark);
  assert.notEqual(zhLight, zhDark);

  for (const svg of [enLight, enDark, zhLight, zhDark]) {
    validateSvg(svg);
    assert.doesNotMatch(svg, /<script/i);
  }
});

test("every drawing and every screenshot carries Orbit's mark in its own outline and colors", async (t) => {
  const { outputs } = await drawFigures(sampleTool(t));
  const terminal = new xterm.Terminal({ cols: 20, rows: 4, allowProposedApi: true });
  const graphics = { pictures: new Map(), grids: new Map(), ids: new Map(), placed: [] };
  for (const theme of ["light", "dark"]) {
    const drawings = outputs.filter(({ filename }) => filename.includes(theme)).map(({ svg }) => svg);
    assert.equal(drawings.length, 2);
    for (const picture of [...drawings, screenPage({ screens: [{ terminal, graphics, title: "pi" }], theme }).html])
      for (const part of markOf(theme)) assert.ok(picture.includes(part), part);
  }
});

test("a screenshot has the pictures of a terminal, whether they came as a PNG or as bare pixels", async () => {
  const pixels = Buffer.from([255, 0, 0, 255, 0, 255, 0, 128]);
  const command = (keys, data) => `\x1b_G${keys};${data.toString("base64")}\x1b\\`;
  const packed = deflateSync(pixels).toString("base64");
  const output = [
    command("a=T,U=1,f=32,s=2,v=1,i=1,c=2,r=1", pixels),
    `\x1b_Ga=T,U=1,f=32,o=z,s=2,v=1,i=2,c=2,r=1,m=1;${packed.slice(0, 8)}\x1b\\\x1b_Gm=0;${packed.slice(8)}\x1b\\`,
    command("a=q,f=100,t=f,i=4", Buffer.from("/tmp/frame.png")),
  ].join("");
  const terminal = { write: () => {}, cursor: () => ({ column: 0, row: 0 }) };
  const { pictures, sizeOf } = await readGraphics(output, terminal);
  assert.deepEqual([...pictures.keys()], ["1", "2"]);
  const png = pictures.get("2");
  assert.deepEqual(png, pictures.get("1"));
  assert.deepEqual(sizeOf("2"), { width: 2, height: 1 });
  const data = png.indexOf("IDAT") + 4;
  // Each line of a PNG begins with the number of its filter.
  assert.deepEqual(
    inflateSync(png.subarray(data, data + png.readUInt32BE(data - 8))),
    Buffer.concat([Buffer.alloc(1), pixels]),
  );
  const again = await readGraphics(command("a=T,U=1,f=100,i=3,c=2,r=1", png), terminal);
  assert.deepEqual(again.pictures.get("3"), png);
});

test("a screenshot can place a hidden picture again without an upload, until its data is freed", async () => {
  const command = (keys) => "\x1b_G" + keys + "\x1b\\";
  const upload = (id) => command("a=T,f=32,s=1,v=1,i=" + id + ",c=1,r=1;/wAA/w==");
  const before = upload(1) + upload(2);
  const hide = command("a=d,d=i,i=1");
  const show = command("a=p,U=1,i=1,c=2,r=1");
  const read = (sequence) =>
    readGraphics(before + sequence, {
      write: () => {},
      cursor: () => ({ column: 0, row: 0 }),
    });
  const visible = await read(hide + show);
  assert.deepEqual(
    visible.placed.map(({ id }) => id),
    ["2"],
  );
  assert.deepEqual(visible.pictures.get("1"), visible.pictures.get("2"));
  assert.deepEqual(visible.grids.get("1"), { columns: 2, rows: 1 });
  const hidden = await read(hide + show + hide);
  assert.equal(hidden.grids.has("1"), false, "the virtual placement is gone too");
  assert.deepEqual(hidden.sizeOf("1"), { width: 1, height: 1 });
  const freed = await read(hide + show + command("a=d,d=I,i=1"));
  assert.deepEqual([...freed.pictures.keys()], ["2"]);
  assert.equal(freed.grids.has("1"), false);
  const none = await read(hide + show + command("a=d,d=a"));
  assert.deepEqual(
    [none.placed.length, none.grids.size, none.pictures.size],
    [0, 1, 2],
    "clearing visible placements does not erase a grid for incoming placeholders",
  );
  assert.equal((await read(command("a=d,d=A"))).pictures.size, 0);
});

/** The colors of a picture with a list of them, pixel by pixel. */
function listedPixels(png) {
  const part = (type) => {
    const at = png.indexOf(type) + 4;
    return png.subarray(at, at + png.readUInt32BE(at - 8));
  };
  const [list, clear, packed] = ["PLTE", "tRNS", "IDAT"].map(part);
  const { width, height } = sizeOf(png);
  const lines = inflateSync(packed);
  return Array.from({ length: width * height }, (_, at) => {
    const number = lines[Math.trunc(at / width) * (width + 1) + 1 + (at % width)];
    return [...list.subarray(number * 3, number * 3 + 3), clear[number]];
  });
}

test("a saved picture has at most 256 colors: the common ones exactly, the others by a close one", () => {
  const [width, height] = [100, 40];
  const ground = [250, 249, 245, 255];
  const colors = Array.from({ length: width * height }, (_, at) =>
    at % 4 ? ground : [(at / 4) % 256, 255 - ((at / 4) % 256), Math.trunc(at / 1024) * 60, 255],
  );
  const small = withFewColors(pngOf(Buffer.from(colors.flat()), width, height));
  assert.deepEqual(sizeOf(small), { width, height });
  const shown = listedPixels(small);
  assert.ok(new Set(shown.map(String)).size <= 256);
  for (const [at, color] of colors.entries()) {
    if (at % 4) assert.deepEqual(shown[at], ground);
    else
      assert.ok(
        color.every((part, index) => Math.abs(part - shown[at][index]) <= 8),
        `${color} became ${shown[at]}`,
      );
  }
});

test("several terminals stand side by side in one picture, and a notification above them", () => {
  const screen = (cols, title) => ({
    title,
    terminal: new xterm.Terminal({ cols, rows: 4, allowProposedApi: true }),
    graphics: { pictures: new Map(), grids: new Map(), ids: new Map(), placed: [] },
  });
  const [one, two] = [screen(40, "Overview"), screen(40, "Inspector")];
  const phones = screenPage({ screens: [one, two], theme: "light" });
  assert.equal(phones.html.match(/class="window phone"/g).length, 2);
  assert.equal(phones.html.match(/class="mark"/g).length, 1);
  const alone = screenPage({ screens: [screen(100, "pi")], theme: "light" });
  const noticed = screenPage({
    screens: [screen(100, "pi")],
    theme: "light",
    notice: { title: "Pi · harbor", body: "Done" },
  });
  assert.match(noticed.html, /Pi · harbor[^]*Done/);
  assert.ok(noticed.size.height > alone.size.height, "it has room above the window");
  assert.equal(noticed.size.width, alone.size.width);
});

test("a screenshot keeps the words in front of a picture on their row", async () => {
  const terminal = new xterm.Terminal({ cols: 24, rows: 1, allowProposedApi: true });
  const picture = "\x1b_Ga=T,U=1,f=100,i=1,c=2,r=1;AAAA\x1b\\";
  const cells = "\x1b[38;2;0;0;1m\u{10eeee}\u0305\u0305\u{10eeee}\u0305\u030d\x1b[39m";
  const graphics = await readGraphics(`${picture}Then ${cells} follows`, {
    write: (text) => new Promise((resolve) => terminal.write(text, resolve)),
    cursor: () => ({ column: 0, row: 0 }),
  });
  const { html } = screenPage({ screens: [{ terminal, graphics, title: "pi" }], theme: "dark" });
  assert.match(html, />Then </);
  assert.match(html, /AAAA/);
  assert.match(html, /> follows/);
});

test("--check passes on fresh drawings and names one that is missing, changed or no longer drawn", async (t) => {
  const dir = sampleTool(t);
  execFileSync(process.execPath, [DRAW, dir]);
  execFileSync(process.execPath, [DRAW, dir, "--check"]);
  const asset = (name) => join(dir, "assets", name);
  unlinkSync(asset("flow.en.dark.svg"));
  writeFileSync(asset("flow.zh-CN.light.svg"), "<svg/>");
  writeFileSync(asset("old.en.light.svg"), "<svg/>");
  writeFileSync(asset("photo.svg"), "<svg/>");
  const { problems } = await checkFigures(dir);
  assert.deepEqual(problems.map((problem) => problem.split(" ")[0]).sort(), [
    "assets/flow.en.dark.svg",
    "assets/flow.zh-CN.light.svg",
    "assets/old.en.light.svg",
  ]);
  assert.throws(() => execFileSync(process.execPath, [DRAW, dir, "--check"], { stdio: "pipe" }), /flow\.en\.dark/);
});

test("validateSvg refuses scripts and external network URLs", () => {
  assert.throws(() => validateSvg("<svg><title>t</title><script>alert(1)</script></svg>"), /<script/);
  assert.throws(
    () =>
      validateSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><title>t</title><image href="https://example.com/a.png"/></svg>',
      ),
    /external URLs/,
  );
});

test("measureText and wrapText estimate Latin, monospace and CJK generously", () => {
  assert.ok(measureText("中文标题", 14) > measureText("Test", 14));
  assert.ok(measureText("code", 13, { mono: true }) > measureText("iiii", 13));
  const enLines = wrapText("One short line that wraps cleanly at spaces", 120, 13);
  assert.ok(enLines.length >= 2);
  const zhLines = wrapText("一段需要在有限宽度内自动换行的中文说明文字", 120, 13);
  assert.ok(zhLines.length >= 2);
});

test("a line that leaves its place is refused, with the drawing and the words", () => {
  const figure = (room) => ({
    id: "wide",
    title: { en: "Wide", zh: "太宽" },
    render: ({ text }) => [text({ x: 700, cy: 120, room, value: "No room at the edge" })],
  });
  assert.throws(() => renderFigure(figure()), /wide\.en\.light\.svg: text wider than its place.*No room at the edge/);
  assert.throws(() => renderFigure(figure(60)), /wide\.en\.light\.svg/);
});

test("renderFigure refuses widow trailing lines (<4 chars) and text taller than its box", () => {
  assert.throws(
    () =>
      renderFigure(
        {
          id: "widow-zh",
          width: 480,
          height: 220,
          title: { en: "Widow check", zh: "孤字检查" },
          render: ({ textBox }) => [
            textBox({
              x: 24,
              y: 80,
              width: 140,
              height: 80,
              size: 14,
              value: { en: "Keep doing real work while it runs", zh: "后台运行命令时继续做别事" },
            }),
          ],
        },
        { tool: "pi-background-task", locale: "zh-CN", theme: "light" },
      ),
    (err) => {
      assert.match(err.message, /widow-zh\.zh-CN\.light\.svg/);
      assert.match(err.message, /后台运行命令时继续做别事/);
      return true;
    },
  );

  assert.throws(
    () =>
      renderFigure(
        {
          id: "widow-en",
          width: 480,
          height: 220,
          title: { en: "Widow check", zh: "孤字检查" },
          render: ({ textBox }) => [
            textBox({
              x: 24,
              y: 80,
              width: 180,
              height: 80,
              size: 14,
              value: { en: "Keep working while Pi runs it", zh: "后台运行命令时继续工作" },
            }),
          ],
        },
        { tool: "pi-background-task", locale: "en", theme: "light" },
      ),
    (err) => {
      assert.match(err.message, /widow-en\.en\.light\.svg/);
      assert.match(err.message, /Keep working while Pi runs it/);
      return true;
    },
  );

  assert.throws(
    () =>
      renderFigure(
        {
          id: "overflow-case",
          width: 480,
          height: 200,
          title: { en: "Overflow check", zh: "溢出检查" },
          render: ({ textBox }) => [
            textBox({
              x: 24,
              y: 80,
              width: 220,
              height: 28,
              size: 14,
              value: {
                en: "First line fits inside the box\nSecond line crosses bottom",
                zh: "第一行文字勉强放得下\n第二行文字超出了底边",
              },
            }),
          ],
        },
        { tool: "pi-background-task", locale: "en", theme: "light" },
      ),
    (err) => {
      assert.match(err.message, /overflow-case\.en\.light\.svg/);
      assert.match(err.message, /Second line crosses bottom/);
      return true;
    },
  );
});
