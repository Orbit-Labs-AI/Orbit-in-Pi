// CFB v3: one FAT sector, one directory sector, and two or fewer streams padded to the normal sector threshold.
function compound(streams) {
  const bytes = Buffer.alloc(512 * (3 + 8 * Object.keys(streams).length));
  const uint = (pos, n) => bytes.writeUInt32LE(n >>> 0, pos);
  bytes.write("d0cf11e0a1b11ae1", "hex");
  bytes.write("3e000300feff09000600", 24, "hex");
  uint(44, 1);
  uint(48, 1);
  uint(56, 4096);
  uint(60, -2);
  uint(68, -2);
  bytes.fill(255, 80, 1024);
  uint(512, -3);
  uint(516, -2);
  function entry(i, name, kind, start, child = -1, right = -1) {
    const at = 1024 + i * 128;
    bytes.write(name, at, "utf16le");
    bytes.writeUInt16LE(name.length * 2 + 2, at + 64);
    bytes[at + 66] = kind;
    bytes[at + 67] = 1;
    uint(at + 68, -1);
    uint(at + 72, right);
    uint(at + 76, child);
    uint(at + 116, start);
    uint(at + 120, i ? 4096 : 0);
  }
  entry(0, "Root Entry", 5, -2, 1);
  const parts = Object.entries(streams);
  parts.forEach(([name, data], index) => {
    const start = 2 + 8 * index;
    entry(index + 1, name, 2, start, -1, index + 1 < parts.length ? index + 2 : -1);
    for (let i = start; i < start + 8; i++) uint(512 + i * 4, i === start + 7 ? -2 : i + 1);
    data.copy(bytes, (start + 1) * 512);
  });
  return bytes;
}
const words = (...values) => {
  const data = Buffer.alloc(2 * values.length);
  values.forEach((value, i) => data.writeUInt16LE(value, 2 * i));
  return data;
};
const dwords = (...values) => {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => data.writeUInt32LE(value >>> 0, 4 * i));
  return data;
};

// Single text run, single spreadsheet cell and single slide using the subset of MS-DOC, MS-XLS and MS-PPT
// described by @silurus/ooxml-legacy-office and its synthetic reader fixtures.
const text = Buffer.from("OrbitText", "utf16le");
function workbook() {
  const rec = (id, data = Buffer.alloc(0)) => Buffer.concat([words(id, data.length), data]);
  const bof = (kind) => rec(0x809, words(0x600, kind, 0, 0));
  const end = rec(10);
  const header = bof(5);
  const shared = rec(0xfc, Buffer.concat([dwords(1, 1), words(text.length / 2), Buffer.of(1), text]));
  const name = Buffer.from("Q1", "utf16le");
  const sheet = rec(0x85, Buffer.concat([dwords(0), words(0, 0x102), name]));
  sheet.writeUInt32LE(header.length + sheet.length + shared.length + end.length, 4);
  const label = rec(0xfd, Buffer.alloc(10));
  return compound({ Workbook: Buffer.concat([header, sheet, shared, end, bof(16), label, end]) });
}
export const xls = workbook();

function presentation() {
  const record = (type, version, ...payload) => {
    const data = Buffer.concat(payload);
    return Buffer.concat([words(version, type), dwords(data.length), data]);
  };
  const slideList = record(4080, 15, record(1011, 0, dwords(2, 0, 0, 0, 0)));
  const doc = record(1000, 15, record(1001, 1, dwords(6400, 4800), Buffer.alloc(32)), slideList);
  // A visible OfficeArt text box needs an anchor and a ruler even with one paragraph.
  const box = record(0xf00d, 15, record(3999, 0, dwords(4)), record(4000, 0, text), record(4006, 0, dwords(0x108, 0)));
  const shape = record(
    0xf004,
    15,
    record(0xf00a, (202 << 4) | 2, dwords(1, 0xa00)),
    record(0xf010, 0, dwords(300, 300, 5400, 1300)),
    box,
  );
  const slide = record(1006, 15, record(1036, 15, record(0xf002, 15, shape)));
  const persist = record(6002, 0, dwords(0x200001, 0, doc.length));
  const editAt = doc.length + slide.length + persist.length;
  const edit = record(4085, 0, dwords(0, 0, 0, doc.length + slide.length, 1, 0, 0));
  const user = record(4086, 0, dwords(20, 0xe391c05f, editAt), words(0, 0x3f4, 3, 0), dwords(8));
  return compound({ "PowerPoint Document": Buffer.concat([doc, slide, persist, edit]), "Current User": user });
}
export const ppt = presentation();

function document() {
  const word = Buffer.alloc(4096);
  const table = Buffer.alloc(4096);
  words(0xa5ec, 0xc1).copy(word);
  word.writeUInt16LE(14, 32);
  word.writeUInt16LE(22, 62);
  word.writeUInt16LE(93, 152);
  word.writeUInt32LE(text.length / 2, 76);
  const start = 1024,
    end = start + text.length;
  text.copy(word, start);
  let offset = 0;
  const add = (field, ...parts) => {
    const bytes = Buffer.concat(parts);
    dwords(offset, bytes.length).copy(word, field);
    bytes.copy(table, offset);
    offset += bytes.length;
  };
  add(0x1a2, Buffer.of(2), dwords(16, 0, text.length / 2), words(0), dwords(start), words(0));
  add(0xa2, words(18, 15, 10), Buffer.alloc(14), words(14, 0, 0xfff1), Buffer.alloc(38));
  const font = Buffer.from("Arial\0", "utf16le");
  add(0x112, words(1, 0), Buffer.of(39 + font.length), Buffer.alloc(39), font);
  const layout = words(
    0xb01f,
    11907,
    0xb020,
    16840,
    0x9023,
    1200,
    0x9024,
    1200,
    0xb021,
    1100,
    0xb022,
    1100,
    0xb017,
    640,
    0xb018,
    640,
    0x500b,
    0,
    0x900c,
    600,
  );
  words(layout.length).copy(word, end);
  layout.copy(word, end + 2);
  add(0xca, dwords(0, text.length / 2), words(0), dwords(end), Buffer.alloc(6));
  for (const [field, page] of [
    [0xfa, 3],
    [0x102, 4],
  ]) {
    add(field, dwords(start, end, page));
    dwords(start, end).copy(word, page * 512);
    word[page * 512 + 511] = 1;
  }
  return compound({ WordDocument: word, "0Table": table });
}
export const doc = document();
