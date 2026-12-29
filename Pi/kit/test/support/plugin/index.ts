import sample, { identity } from "./src/extension.ts";
import { pluginEntry } from "./src/kit/entry.ts";

export default pluginEntry(identity, sample);
