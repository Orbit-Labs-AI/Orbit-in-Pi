import { execFileSync } from "node:child_process";
import { readFileSync, openSync, writeSync, closeSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateRawSync, gzipSync } from "node:zlib";
import { packageFolder } from "../../src/files/packages.ts";
import { writePdf } from "./pdf.mjs";
import { noisePng } from "./visual-fixtures.mjs";
import { zip } from "./zip.mjs";

const hostile =
  '<script>document.body.replaceChildren("executed")</script><img src="https://example.invalid/" onerror="alert(1)">';
const text = "OrbitText";
const drawio =
  '<mxGraphModel><root><mxCell value="OrbitText" vertex="1" id="box"><mxGeometry x="10" y="20" width="140" height="60"/></mxCell></root></mxGraphModel>';
const picture = noisePng(40, 32);

function sqlite(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE "A""B" (name TEXT, n INTEGER, bytes BLOB);
    INSERT INTO "A""B" VALUES ('OrbitText', 9007199254740993, X'FF');
    CREATE TABLE another (x TEXT);
    INSERT INTO another VALUES ('Second table');
    CREATE VIEW skipped AS SELECT 'not a table';`);
  } finally {
    db.close();
  }
  return readFileSync(file);
}

// A row group with one plain page per required column, written in compact Thrift.
function integer(n) {
  const bytes = [];
  do {
    bytes.push((n % 128) | (n >= 128 ? 128 : 0));
    n = Math.floor(n / 128);
  } while (n);
  return bytes;
}
const zig = (n) => integer(n * 2);
const list = (n) => (n < 15 ? [16 * n + 12] : [252, ...integer(n)]);
const binary = (s) => [...integer(s.length), ...Buffer.from(s)];

export function parquet({ count = 1, width = 1, dates = false, pageCount = count } = {}) {
  const magic = Buffer.from("PAR1");
  const body = [magic],
    fields = [],
    chunks = [];
  let offset = 4;
  for (let i = 0; i < width; i++) {
    const name = binary(width === 1 ? "name" : "c" + i);
    const type = dates ? 2 : 12;
    const data = dates
      ? Buffer.alloc(count * 4)
      : Buffer.from((String.fromCharCode(text.length, 0, 0, 0) + text).repeat(count));
    const header = Buffer.from([
      21,
      0,
      21,
      ...zig(data.length),
      21,
      ...zig(data.length),
      44,
      21,
      ...zig(pageCount),
      21,
      0,
      21,
      6,
      21,
      6,
      0,
      0,
    ]);
    const length = header.length + data.length;
    body.push(header, data);
    fields.push(21, type, 37, 0, 24, ...name, 37, dates ? 12 : 0, 0);
    chunks.push(
      38,
      ...zig(offset),
      28,
      21,
      type,
      25,
      21,
      0,
      25,
      24,
      ...name,
      21,
      0,
      22,
      ...zig(count),
      22,
      ...zig(length),
      22,
      ...zig(length),
      38,
      ...zig(offset),
      0,
      0,
    );
    offset += length;
  }
  const root = [72, ...binary("schema"), 21, ...zig(width), 0];
  const group = [25, ...list(width), ...chunks, 22, ...zig(offset - 4), 22, ...zig(count), 0];
  const info = Buffer.from([21, 2, 25, ...list(width + 1), ...root, ...fields, 22, ...zig(count), 25, 28, ...group, 0]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(info.length);
  return Buffer.concat([...body, info, length, magic]);
}

export function database(file, sql) {
  const db = new DatabaseSync(file);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
  return file;
}

function record(name, type, payload) {
  const data = Buffer.alloc(512 + Math.ceil(payload.length / 512) * 512);
  data.write(name, 0, 100);
  data.write(payload.length.toString(8).padStart(11, "0"), 124);
  data.fill(32, 148, 156);
  data.write(type, 156);
  data.write("ustar", 257);
  data.write(
    data
      .subarray(0, 512)
      .reduce((a, b) => a + b, 0)
      .toString(8)
      .padStart(6, "0") + "\0 ",
    148,
  );
  payload.copy(data, 512);
  return data;
}

function tar() {
  return Buffer.concat([record("OrbitText.txt", "0", Buffer.from("abc")), Buffer.alloc(1024)]);
}

export function extendedTar() {
  const long = "directory/".repeat(14) + "name.txt";
  const path = " path=" + long + "\n";
  const pax = String(path.length + 3) + path;
  return gzipSync(
    Buffer.concat([
      record("PaxHeader", "x", Buffer.from(pax)),
      record("abbreviated", "0", Buffer.alloc(33 * 1024 ** 2)),
      record("././@LongLink", "L", Buffer.from("gnu/" + long + "\0")),
      record("abbreviated", "0", Buffer.from("abc")),
      Buffer.alloc(1024),
    ]),
  );
}

export function largeZip(path) {
  const prefix = 65 * 1024 ** 2;
  const data = zip({ "AAAA.txt": "example" });
  for (let i = data.indexOf("AAAA"); i !== -1; i = data.indexOf("AAAA")) Buffer.from("b1a8b8e6", "hex").copy(data, i);
  const index = data.readUInt32LE(data.length - 6);
  data.writeUInt32LE(prefix + index, data.length - 6);
  data.writeUInt32LE(prefix, index + 42);
  const fd = openSync(path, "w");
  try {
    writeSync(fd, data, 0, data.length, prefix);
  } finally {
    closeSync(fd);
  }
}
export function samples(dir) {
  const preview = zip({ "Preview.png": picture });
  const pdf = readFileSync(writePdf(join(dir, "embedded.pdf")));
  return {
    "run.ipynb": JSON.stringify({
      cells: [
        { cell_type: "markdown", source: ["# Test **notebook**"] },
        {
          cell_type: "code",
          source: "print('not run')",
          execution_count: 3,
          outputs: [
            { output_type: "stream", text: ["printed", " value"] },
            {
              output_type: "execute_result",
              data: { "text/html": "<table><tr><td>OrbitText</td></tr></table>" + hostile },
            },
            { output_type: "display_data", data: { "image/png": picture.toString("base64") } },
            { output_type: "error", traceback: ["ValueError: example"] },
          ],
        },
      ],
    }),
    "options.json": JSON.stringify({ branch: { value: text, number: 9007199254740992 }, other: true }),
    "options.yaml": 'branch:\n  - name: "OrbitText"\n',
    "options.toml": '[branch]\nvalue = "OrbitText"',
    "options.xml": '<sample id="1"><branch>OrbitText</branch></sample>',
    "change.patch": "--- a/file\n+++ b/file\n@@ -1,2 +1,2 @@\n--- Old line\n+++ OrbitText\n unchanged\n",
    "data.sqlite": sqlite(join(dir, "test-db")),
    "data.parquet": parquet(),
    "book.epub": zip({
      "META-INF/container.xml": '<container><rootfiles><rootfile full-path="Books/book.opf"/></rootfiles></container>',
      "Books/book.opf":
        '<package><manifest><item id="b" href="two.xhtml"/><item id="a" href="one.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
      "Books/one.xhtml": "<h1>First chapter</h1>" + "<br>".repeat(240) + hostile,
      "Books/two.xhtml": "<h1>Second chapter</h1><p>OrbitText</p>",
    }),
    "files.zip": zip({ "OrbitText.txt": "file", "../../elsewhere": "nothing writes this" }),
    "files.tar": tar(),
    "files.tgz": gzipSync(tar()),
    "OrbitText.gz": gzipSync("example"),
    "mail.eml": [
      "From: Sender <sender@example.org>",
      "Subject: =?utf-8?B?5L2g5aW9?=",
      "Content-Type: multipart/mixed; boundary=Part",
      "",
      "--Part",
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("<p>OrbitText</p>" + hostile).toString("base64"),
      "--Part",
      'Content-Disposition: attachment; filename="notes.txt"',
      "",
      "not shown",
      "--Part--",
    ].join("\r\n"),
    "face.woff2": readFileSync(join(packageFolder("katex"), "dist/fonts/KaTeX_Main-Regular.woff2")),
    "sketch.excalidraw": JSON.stringify({ elements: [{ type: "text", x: 20, y: 10, width: 100, height: 30, text }] }),
    "plan.drawio":
      "<mxfile><diagram>" + deflateRawSync(encodeURIComponent(drawio)).toString("base64") + "</diagram></mxfile>",
    "ideas.canvas": JSON.stringify({
      nodes: [
        { id: "1", type: "text", x: 10, y: 20, width: 120, height: 50, text },
        { id: "2", type: "text", x: 200, y: 20, width: 120, height: 50, text: "Next" },
      ],
      edges: [{ fromNode: "1", toNode: "2" }],
    }),
    "chart.mmd": "flowchart LR\nA[OrbitText] --> B[Finish]",
    "plan.dot": "digraph { OrbitText -> Finish; }",
    "book.pages": preview,
    "table.numbers": preview,
    "talk.key": zip({ "QuickLook/Preview.pdf": pdf }),
    "events.log": "OrbitText\n",
  };
}

export function macPicture(input, format) {
  const output = input + "." + format;
  execFileSync("/usr/bin/sips", ["-s", "format", format, input, "--out", output], { timeout: 6000 });
  return readFileSync(output);
}

export function book(chapters) {
  const ids = chapters.map((_, i) => "chapter" + i);
  return zip({
    "META-INF/container.xml": '<container><rootfile full-path="book.opf"/></container>',
    "book.opf":
      "<package><manifest>" +
      ids.map((id) => `<item id="${id}" href="${id}.xhtml"/>`).join("") +
      "</manifest><spine>" +
      ids.map((id) => `<itemref idref="${id}"/>`).join("") +
      "</spine></package>",
    ...Object.fromEntries(
      chapters.map((body, i) => [
        ids[i] + ".xhtml",
        body
          ? `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title/><script src="https://example.invalid/script.js"/></head><body>${body}</body></html>`
          : "",
      ]),
    ),
  });
}

export const foldedMail = [
  "From: Sender <sender@example.org>",
  "Subject: =?UTF-8?B?" + Buffer.from("关于季度报告的").toString("base64") + "?=",
  " =?UTF-8?B?" + Buffer.from("修改意见").toString("base64") + "?=",
  "Content-Type: multipart/mixed; boundary=X",
  "",
  "--X",
  "Content-Type: multipart/alternative; boundary=X_long",
  "",
  "--X_long",
  "Content-Type: text/html",
  "",
  "<p>Redundant HTML</p>",
  "--X_long",
  "Content-Type: text/plain; charset=cp936",
  "",
  "Chosen plain text",
  "--X_long--",
  "--X",
  "Content-Disposition: attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf",
  "",
  "skip me",
  "--X",
  "",
  "Headerless part",
  "--X",
  "Content-Type: text/html",
  "",
  "<table><tr><td>".repeat(17) + "Newsletter" + "</td></tr></table>".repeat(17),
  "--X",
  "Content-Type: text/plain; charset=unrecognized",
  "",
  "Last part",
].join("\r\n");

export const laneDiagram =
  "<mxfile><diagram><mxGraphModel><root>" +
  [40, 400]
    .map(
      (x, i) =>
        `<mxCell id="p${i}" vertex="1" style="swimlane" value="Group"><mxGeometry x="${x}" y="40" width="300" height="200"/></mxCell><mxCell id="c${i}" parent="p${i}" vertex="1" value="Card"><mxGeometry x="30" y="60" width="100" height="40"/></mxCell>`,
    )
    .join("") +
  "</root></mxGraphModel></diagram></mxfile>";
