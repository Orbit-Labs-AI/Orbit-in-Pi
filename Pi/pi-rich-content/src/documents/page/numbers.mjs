const AMOUNT = /^([+-]?)[£$€¥]?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)([eE][+-]?\d+)?(%?)$/;

/** What a cell counts, with its currency or as a share; undefined for text. */
export function number(value) {
  const match = AMOUNT.exec(value.trim());
  if (!match) return;
  const amount = Number(match[1] + match[2].replaceAll(",", "") + (match[3] ?? ""));
  if (Number.isFinite(amount)) return match[4] ? amount / 100 : amount;
}

/** Whether all that is said in a column are numbers, whose ends belong below each other. */
export function isNumeric(values) {
  const said = values.map((value) => value.trim()).filter((value) => value && !/^[-–—]+$/.test(value));
  return said.length > 0 && said.every((value) => number(value) !== undefined);
}
