import { STYLES } from "./ooxml.mjs";
import { zip } from "./zip.mjs";

const SCHEMAS = "http://schemas.openxmlformats.org";
const RELATIONS = `${SCHEMAS}/officeDocument/2006/relationships`;
const TYPES = "application/vnd.openxmlformats-officedocument";
const MAIN = `${SCHEMAS}/spreadsheetml/2006/main`;
const text = (value) => value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const letter = (column) => String.fromCharCode(65 + column);

/** How programs store a formula: openpyxl without a result, XlsxWriter with a zero, Excel with what it calculated. */
export const openpyxl = (address, formula) => `<c r="${address}"><f>${text(formula)}</f><v></v></c>`;
export const xlsxWriter = (address, formula) => `<c r="${address}"><f>${text(formula)}</f><v>0</v></c>`;
export const stored = (formula, result) => ({
  xml: (address) => {
    const type = typeof result === "string" ? ' t="str"' : "";
    return `<c r="${address}"${type}><f>${text(formula)}</f><v>${text(String(result))}</v></c>`;
  },
});

function cell(value, address, formula) {
  if (value === null) return "";
  if (typeof value === "object") return value.xml(address);
  if (typeof value === "number") return `<c r="${address}"><v>${value}</v></c>`;
  if (typeof value === "boolean") return `<c r="${address}" t="b"><v>${Number(value)}</v></c>`;
  if (value.startsWith("=")) return formula(address, value.slice(1));
  return `<c r="${address}" t="inlineStr"><is><t>${text(value)}</t></is></c>`;
}

const relationships = (list) =>
  `<Relationships xmlns="${SCHEMAS}/package/2006/relationships">${list
    .map(([kind, target], n) => `<Relationship Id="rId${n + 1}" Type="${RELATIONS}/${kind}" Target="${target}"/>`)
    .join("")}</Relationships>`;

/** A column chart in this color. XlsxWriter also writes down the numbers it shows, a zero for every formula. */
function chart({ categories, values, color, copies }) {
  const copy = copies
    ? `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${copies.length}"/>${copies.map((v, n) => `<c:pt idx="${n}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numCache>`
    : "";
  return `<c:chartSpace xmlns:c="${SCHEMAS}/drawingml/2006/chart" xmlns:a="${SCHEMAS}/drawingml/2006/main"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr><c:cat><c:strRef><c:f>${categories}</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>${values}</c:f>${copy}</c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:scaling/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
}

const DRAWING = `<xdr:wsDr xmlns:xdr="${SCHEMAS}/drawingml/2006/spreadsheetDrawing" xmlns:a="${SCHEMAS}/drawingml/2006/main"><xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>6</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>20</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${SCHEMAS}/drawingml/2006/chart"><c:chart xmlns:c="${SCHEMAS}/drawingml/2006/chart" xmlns:r="${RELATIONS}" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;

/**
 * A workbook of rows of values; a text that begins with "=" is a formula. The chart is on the first sheet. `drawn` is for
 * the engine that shows it.
 */
export function workbook(
  sheets,
  { asks = true, formula = openpyxl, names = {}, series, change = (xml) => xml, drawn = false } = {},
) {
  const parts = Object.entries(sheets).map(([, rows], n) => {
    const data = rows
      .map(
        (row, r) =>
          `<row r="${r + 1}">${row.map((value, c) => cell(value, letter(c) + (r + 1), formula)).join("")}</row>`,
      )
      .join("");
    const drawing = series && n === 0 ? '<drawing r:id="rId1"/>' : "";
    return change(
      `<worksheet xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheetData>${data}</sheetData>${drawing}</worksheet>`,
    );
  });
  const listed = Object.keys(sheets).map(
    (name, n) => `<sheet name="${text(name)}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`,
  );
  const defined = Object.entries(names).map(([name, ref]) => `<definedName name="${name}">${text(ref)}</definedName>`);
  const override = (part, type) => `<Override PartName="/${part}" ContentType="${TYPES}.${type}+xml"/>`;
  return zip({
    "[Content_Types].xml": `<Types xmlns="${SCHEMAS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${override("xl/workbook.xml", "spreadsheetml.sheet.main")}${parts.map((_, n) => override(`xl/worksheets/sheet${n + 1}.xml`, "spreadsheetml.worksheet")).join("")}${series ? override("xl/drawings/drawing1.xml", "drawing") + override("xl/charts/chart1.xml", "drawingml.chart") : ""}</Types>`,
    "_rels/.rels": relationships([["officeDocument", "xl/workbook.xml"]]),
    ...(drawn ? { "xl/styles.xml": STYLES } : {}),
    "xl/workbook.xml": `<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets>${listed.join("")}</sheets><definedNames>${defined.join("")}</definedNames><calcPr calcId="124519"${asks ? ' fullCalcOnLoad="1"' : ""}/></workbook>`,
    "xl/_rels/workbook.xml.rels": relationships(parts.map((_, n) => ["worksheet", `worksheets/sheet${n + 1}.xml`])),
    ...Object.fromEntries(parts.map((part, n) => [`xl/worksheets/sheet${n + 1}.xml`, part])),
    ...(series
      ? {
          "xl/worksheets/_rels/sheet1.xml.rels": relationships([["drawing", "../drawings/drawing1.xml"]]),
          "xl/drawings/drawing1.xml": DRAWING,
          "xl/drawings/_rels/drawing1.xml.rels": relationships([["chart", "../charts/chart1.xml"]]),
          "xl/charts/chart1.xml": chart(series),
        }
      : {}),
  });
}
