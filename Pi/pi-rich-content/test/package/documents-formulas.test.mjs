import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { sdkPath } from "../support/host.mjs";
import { toolDir } from "../support/pi.mjs";
import { workbook } from "../support/workbooks.mjs";

test("the installed reader can calculate a workbook without the development packages", async () => {
  const root = packedTool(toolDir);
  const { createJiti } = createRequire(sdkPath)("jiti");
  const { readerFile } = await createJiti(import.meta.url).import(join(root, "src/documents/reader-files.ts"));
  const { calculate } = await import(readerFile("/.pi/page/formulas.mjs"));
  const library = await import(readerFile("/.pi/xlcalc/xlcalc.mjs"));
  const result = await calculate(workbook({ Sales: [[7, 8, "=A1*B1"]] }), () => library);
  const { cached } = await library.readXlsx(result.bytes);
  assert.equal(cached.sheets[0].cells.C1.value, 56);
});
