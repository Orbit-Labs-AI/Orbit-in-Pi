import assert from "node:assert/strict";
import test from "node:test";
import { recordingPi } from "../testkit/extension-api.mjs";

test("native and configured providers register and unregister by id", () => {
  const { pi, providers } = recordingPi();
  const provider = { id: "native", models: [] };
  const config = { models: [] };
  pi.registerProvider(provider);
  pi.registerProvider("other", config);
  assert.deepEqual(
    [...providers],
    [
      ["native", provider],
      ["other", config],
    ],
  );
  pi.unregisterProvider("native");
  assert.deepEqual([...providers.keys()], ["other"]);
});
