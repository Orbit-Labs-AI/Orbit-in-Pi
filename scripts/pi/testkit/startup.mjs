import { writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { loadExtensions } from "./sdk.mjs";

const measure = async (file) => {
  const settings = SettingsManager.inMemory({});
  const start = performance.now();
  const { errors } = await loadExtensions(process.cwd(), process.env.PI_CODING_AGENT_DIR, settings, [file]);
  if (errors.length) throw new Error(errors.join("; "));
  return performance.now() - start;
};

await measure(fileURLToPath(new URL("./empty-extension.ts", import.meta.url)));
writeSync(3, String(await measure(process.argv[2])));
process.exit(0);
