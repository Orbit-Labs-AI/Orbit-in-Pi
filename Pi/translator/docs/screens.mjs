import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { textOf } from "../../../scripts/pi/testkit/model.mjs";

export default [
  {
    name: "screen",
    title: "Pi · Translator",
    folder: "example",
    columns: 94,
    rows: 23,
    sandbox: {
      tools: [],
      extensions: [fileURLToPath(new URL("../pi/index.ts", import.meta.url))],
    },
    prepare(cwd, pi) {
      pi.env.TRANSLATOR_CONFIG = join(cwd, "config.json");
      writeFileSync(pi.env.TRANSLATOR_CONFIG, JSON.stringify({ outputEnabled: true }));
    },
    respond({ messages }) {
      const prompt = textOf(messages.at(-1));
      if (prompt.startsWith("如何")) return prompt.replace("如何只运行 ", "How can I run just ").replace("？", "?");
      if (prompt.startsWith("Run "))
        return prompt.replace("Run ", "运行 ").replace(" to test only this file.", "，只测试这个文件。");
      return "Run `node --test parser.test.mjs` to test only this file.";
    },
    async act(ui) {
      ui.send("如何只运行 `parser.test.mjs`？");
      await ui.see("只测试这个文件");
    },
  },
];
