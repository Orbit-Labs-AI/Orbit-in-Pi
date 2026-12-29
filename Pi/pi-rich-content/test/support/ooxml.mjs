import { crc32 } from "node:zlib";

// Minimal stored ZIPs for the actual Office engines. No generators or office suites on the test machine.
export function zip(files) {
  const entries = [],
    index = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const path = Buffer.from(name),
      bytes = Buffer.from(text);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(bytes.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(path.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 4);
    header.copy(directory, 6, 4);
    directory.writeUInt32LE(offset, 42);
    index.push(directory, path);
    entries.push(header, path, bytes);
    offset += header.length + path.length + bytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(index.length / 2, 8);
  end.writeUInt16LE(index.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(index).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, ...index, end]);
}

const xml = "http://schemas.openxmlformats.org";
export const rel = xml + "/officeDocument/2006/relationships";
export const namespace = (kind) => xml + "/" + kind + "/2006/main";
export const relationships = (target, kind) =>
  `<Relationships xmlns="${xml}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/${kind}" Target="${target}"/></Relationships>`;
export function office(main, files) {
  const directory = main.split("/")[0];
  return zip({
    "[Content_Types].xml": `<Types xmlns="${xml}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${main}" ContentType="application/vnd.openxmlformats-officedocument.${{ word: "wordprocessingml.document", xl: "spreadsheetml.sheet", ppt: "presentationml.presentation" }[directory]}.main+xml"/></Types>`,
    "_rels/.rels": relationships(main, "officeDocument"),
    ...files,
  });
}

export const word = (body) =>
  office("word/document.xml", {
    "word/document.xml": `<w:document xmlns:w="${namespace("wordprocessingml")}"><w:body>${body}</w:body></w:document>`,
  });

/** The engine that draws a workbook refuses one without these. */
export const STYLES = `<styleSheet xmlns="${namespace("spreadsheetml")}"><fonts count="1"><font><sz val="12"/><name val="Arial"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellXfs></styleSheet>`;
/** A workbook with one sheet, named Orders; `rows` is its XML. */
export const workbook = (rows) =>
  office("xl/workbook.xml", {
    "xl/styles.xml": STYLES,
    "xl/workbook.xml": `<workbook xmlns="${namespace("spreadsheetml")}" xmlns:r="${rel}"><sheets><sheet name="Orders" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relationships("worksheets/sheet1.xml", "worksheet"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${namespace("spreadsheetml")}"><sheetData>${rows}</sheetData></worksheet>`,
  });

/** A shape of a slide, with some lines of text or none. */
export const shape = (...lines) => {
  const text = lines.map((line) => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`).join("");
  const words = text && `<p:txBody><a:bodyPr/>${text}</p:txBody>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="123000" y="200000"/><a:ext cx="5000000" cy="1000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>${words}</p:sp>`;
};
/** A presentation with a slide for each of the shapes. */
export function deck(...shapes) {
  const numbers = shapes.map((_, i) => i + 1);
  const ids = numbers.map((n) => `<p:sldId id="${255 + n}" r:id="rId${n}"/>`).join("");
  const links = numbers
    .map((n) => `<Relationship Id="rId${n}" Type="${rel}/slide" Target="slides/slide${n}.xml"/>`)
    .join("");
  const slide = (tree) =>
    `<p:sld xmlns:p="${namespace("presentationml")}" xmlns:a="${namespace("drawingml")}"><p:cSld><p:spTree>${tree}</p:spTree></p:cSld></p:sld>`;
  return office("ppt/presentation.xml", {
    "ppt/presentation.xml": `<p:presentation xmlns:p="${namespace("presentationml")}" xmlns:r="${rel}"><p:sldIdLst>${ids}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="${xml}/package/2006/relationships">${links}</Relationships>`,
    ...Object.fromEntries(shapes.map((tree, i) => [`ppt/slides/slide${i + 1}.xml`, slide(tree)])),
  });
}
/** A presentation of one slide with some lines of text. */
export const slides = (...lines) => deck(shape(...lines));
