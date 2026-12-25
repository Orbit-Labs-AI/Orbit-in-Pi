import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { crc32, deflateSync } from "node:zlib";
import { Resvg } from "@resvg/resvg-js";

export const request = (source, options = {}) => ({
  kind: "mermaid",
  source,
  widthPx: 640,
  heightPx: 400,
  columns: 64,
  rows: 20,
  ...options,
});
export const uri = (bytes, mime = "png") => `data:image/${mime};base64,${Buffer.from(bytes).toString("base64")}`;
export function png(width = 100, height = 60, body = '<rect width="100%" height="100%" fill="red"/>') {
  return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`, {
    font: { loadSystemFonts: false },
    logLevel: "off",
  })
    .render()
    .asPng();
}
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  body.copy(result, 4);
  result.writeUInt32BE(crc32(body), result.length - 4);
  return result;
};
const pngFile = (header, data) =>
  Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", data),
    chunk("IEND", Buffer.alloc(0)),
  ]);
/** A one-color picture of any size; without `pixels` it only claims it. */
export function plainPng(width, height, pixels = true) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return pngFile(header, deflateSync(Buffer.alloc(pixels ? (width * 3 + 1) * height : 1)));
}
export function noisePng(width = 512, height = 256) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  let value = 123456789;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = y * (width * 4 + 1) + 1 + x * 4;
      for (let c = 0; c < 3; c++) {
        value ^= value << 13;
        value ^= value >>> 17;
        value ^= value << 5;
        raw[at + c] = value & 255;
      }
      raw[at + 3] = 255;
    }
  return pngFile(header, deflateSync(raw));
}
export function pixelsOfFrame(frame) {
  return new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${frame.widthPx}" height="${frame.heightPx}"><image width="${frame.widthPx}" height="${frame.heightPx}" xlink:href="data:image/png;base64,${frame.data}"/></svg>`,
    { font: { loadSystemFonts: false }, logLevel: "off" },
  ).render().pixels;
}
export function jpeg() {
  const segment = (marker, body) =>
    Buffer.concat([Buffer.from([255, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  const huffman = (id) => Buffer.from([id, 1, ...Array(15).fill(0), 0]);
  return Buffer.concat([
    Buffer.from([255, 216]),
    segment(0xdb, Buffer.from([0, ...Array(64).fill(1)])),
    segment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
    segment(0xc4, Buffer.concat([huffman(0), huffman(0x10)])),
    segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x3f, 255, 217]),
  ]);
}
export const gif = Buffer.concat([
  Buffer.from("GIF89a"),
  Buffer.from([1, 0, 1, 0, 0x80, 0, 0]),
  Buffer.from([255, 0, 0, 0, 0, 255]),
  Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b]),
]);
export const webp = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");

// Synthetic examples for every non-error detector registered by the pinned
// Mermaid 12.2.0 full bundle. The browser test compares these IDs to its local
// getRegisteredDiagramsMetadata(), so dependency upgrades cannot omit families.
export const diagrams = {
  "flowchart-v2":
    'flowchart LR\nsubgraph Group\nA([Start]) --> B{Choice}\nB --> C[(Store)]\nB --> D@{ shape: hex, label: "Finish" }\nend',
  "flowchart-elk": "flowchart-elk LR\nA --> B",
  sequence: "sequenceDiagram\nparticipant A as Alice\nparticipant B as Bob\nA->>B: Hello\nB-->>A: Reply",
  classDiagram: "classDiagram\nclass Animal {\n+name: string\n+move()\n}\nAnimal <|-- Cat",
  stateDiagram: "stateDiagram-v2\n[*] --> Idle\nIdle --> Active\nActive --> [*]",
  er: "erDiagram\nPERSON ||--o{ ORDER : places\nPERSON {\nint id\nstring name\n}",
  gantt:
    "gantt\ntitle Synthetic schedule\ndateFormat YYYY-MM-DD\ntodayMarker off\nsection Work\nFirst :a, 2026-01-01, 2d\nNext :after a, 1d",
  pie: 'pie showData\ntitle Shares\n"First" : 60\n"Second" : 40',
  journey: "journey\ntitle Synthetic day\nsection Morning\nWork: 5: Alice\nReview: 3: Bob",
  gitGraph: "gitGraph\ncommit\nbranch develop\ncheckout develop\ncommit\ncheckout main\nmerge develop",
  mindmap: "mindmap\n  root((Topic))\n    First\n      Child\n    Second",
  timeline: "timeline\ntitle Local history\n2025 : Start\n2026 : Finish : Review",
  quadrantChart:
    "quadrantChart\ntitle Priorities\nx-axis Low --> High\ny-axis Low --> High\nquadrant-1 Act\nquadrant-2 Plan\nquadrant-3 Ignore\nquadrant-4 Watch\nTask: [0.7, 0.8]",
  xychart: 'xychart\ntitle Samples\nx-axis [A, B, C]\ny-axis "Value" 0 --> 10\nbar [2, 5, 8]\nline [3, 6, 9]',
  requirement:
    'requirementDiagram\nrequirement req {\nid: 1\ntext: "Bounded output"\nrisk: low\nverifymethod: test\n}\nelement check {\ntype: "test"\n}\ncheck - verifies -> req',
  sankey: "sankey\nSource,Middle,10\nMiddle,Finish,8",
  block: 'block\ncolumns 2\nA["First"] B["Second"]\nA --> B',
  packet: 'packet\ntitle Header\n0-7: "Type"\n8-15: "Length"',
  architecture:
    "architecture-beta\ngroup api(cloud)[API]\nservice db(database)[Database] in api\nservice server(server)[Server] in api\ndb:L -- R:server",
  kanban: "kanban\nTodo[To do]\n  task[Review]\nDone[Done]\n  complete[Complete]",
  radar: "radar-beta\ntitle Scores\naxis A, B, C\ncurve First{3, 4, 5}\ncurve Second{5, 3, 4}",
  treemap: 'treemap-beta\n"Root"\n  "First": 10\n  "Second": 20',
  c4: 'C4Context\ntitle Synthetic context\nPerson(user, "User", "Reader")\nSystem(app, "App", "Local")\nRel(user, app, "Uses")',
  info: "info",
  agentflow: "agentflow-beta\nA[Start] --> B[Finish]",
  swimlane: "swimlane-beta\nsubgraph Team\nA[First] --> B[Second]\nend",
  treeView: "treeView-beta\nproject/\n    src/\n        index.ts\n    README.md",
  eventmodeling: 'eventmodeling\ntf 1 ui Screen "Input"\ntf 2 cmd Submit "Action"\ntf 3 evt Submitted "Result"',
  ishikawa: "ishikawa-beta\nEffect\n  People\n    Training\n  Process\n    Review",
  venn: 'venn-beta\nset A["First"]\nset B["Second"]\nunion A, B: 2',
  usecase: 'usecase-beta\nactor user("User")\napp("Read")\nuser --> app',
  wardley: "wardley-beta\ntitle Local map\nanchor User [0.95, 0.7]\ncomponent App [0.8, 0.6]\nUser -> App",
  cynefin: 'cynefin-beta\nclear\n  "Routine"\ncomplex\n  "Explore"\n',
  railroad: 'railroad-beta\nstart = terminal("hello");',
  railroadEbnf: 'railroad-ebnf-beta\nstart = "hello";',
  railroadAbnf: 'railroad-abnf-beta\nstart = "hello";',
  railroadPeg: 'railroad-peg-beta\nstart <- "hello";',
};

// An intentionally wedged synthetic worker verifies the *parent* PID watchdog
// against real Chrome, without changing a production worker or other processes.
if (!isMainThread && workerData?.visualHangFixture) {
  const { VisualBrowser } = await import("../../src/pictures/visual-browser.mjs");
  let acknowledge;
  let rendered = false;
  const browser = new VisualBrowser({
    mermaid: workerData.mermaid,
    onBrowser: (owner) =>
      new Promise((resolve) => {
        acknowledge = resolve;
        parentPort.postMessage({ type: "browser-started", ...owner });
      }),
    onBrowserClosed: (owner) => parentPort.postMessage({ type: "browser-stopped", ...owner }),
  });
  parentPort.on("message", async (message) => {
    if (message.type === "browser-owned") {
      acknowledge?.();
      return;
    }
    if (message.type === "shutdown") {
      await browser.dispose();
      parentPort.postMessage({ type: "shutdown" });
      parentPort.close();
      return;
    }
    if (message.type !== "render") return;
    if (rendered) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      return;
    }
    const frame = await browser.render(message.requests[0]);
    rendered = true;
    parentPort.postMessage({ type: "result", id: message.id, offset: 0, results: [{ result: frame }] });
  });
}
