import { namespace, office, rel, relationships, word, workbook, zip } from "./ooxml.mjs";

export const docx = word("<w:p><w:r><w:t>OrbitText</w:t></w:r></w:p>");
export const xlsx = workbook('<row r="1"><c r="A1" t="inlineStr"><is><t>OrbitText</t></is></c></row>');
export const pptx = office("ppt/presentation.xml", {
  "ppt/presentation.xml": `<p:presentation xmlns:p="${namespace("presentationml")}" xmlns:r="${rel}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": relationships("slides/slide1.xml", "slide"),
  "ppt/slides/slide1.xml": `<p:sld xmlns:p="${namespace("presentationml")}" xmlns:a="${namespace("drawingml")}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="123000" y="200000"/><a:ext cx="5000000" cy="1000000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>OrbitText</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
});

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
