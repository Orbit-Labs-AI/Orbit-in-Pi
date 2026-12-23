import register from "./src/extension.ts";
import { IDENTITY } from "./src/identity.ts";
import { pluginEntry } from "./src/kit/entry.ts";

export default pluginEntry(IDENTITY, register);
