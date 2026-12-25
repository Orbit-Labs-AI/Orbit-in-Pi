import { slides, word, workbook, zip } from "./ooxml.mjs";

export const docx = word("<w:p><w:r><w:t>OrbitText</w:t></w:r></w:p>");
export const xlsx = workbook('<row r="1"><c r="A1" t="inlineStr"><is><t>OrbitText</t></is></c></row>');
export const pptx = slides("OrbitText");

function odf(kind, content) {
  const mimetype = "application/vnd.oasis.opendocument." + kind;
  const names = ["office", "text", "table", "drawing", "svg-compatible"]
    .map(
      (name) =>
        `xmlns:${name === "drawing" ? "draw" : name === "svg-compatible" ? "svg" : name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`,
    )
    .join(" ");
  return zip({
    mimetype,
    "META-INF/manifest.xml": `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mimetype}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`,
    "content.xml": `<office:document-content ${names} office:version="1.2"><office:body><office:${kind}>${content}</office:${kind}></office:body></office:document-content>`,
  });
}
const paragraph = "<text:p>OrbitText</text:p>";
export const odt = odf("text", paragraph);
export const ods = odf(
  "spreadsheet",
  `<table:table table:name="Orders"><table:table-row><table:table-cell office:value-type="string">${paragraph}</table:table-cell></table:table-row></table:table>`,
);
export const odp = odf(
  "presentation",
  `<draw:page draw:name="Overview"><draw:frame svg:x="1cm" svg:y="1cm" svg:width="10cm" svg:height="3cm"><draw:text-box>${paragraph}</draw:text-box></draw:frame></draw:page>`,
);
