import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { Screen } from "../../../scripts/pi/testkit/screen.mjs";
import { SIZES } from "../../kit/test/support/layout.mjs";
import { translatorStatus } from "../pi/controls.mjs";
import { shortcuts } from "../pi/keys.mjs";
import { showSettings } from "../pi/settings.mjs";
import { showPanel } from "../src/kit/layout/show.ts";
import { modelCalls } from "./fixtures/model-calls.mjs";

const shared = "family-" + "very-long-shared-id-".repeat(3);
const provider = "work-" + "same-account-".repeat(2) + "east";
async function harness(t, { columns = 100, rows = 24, locked = false } = {}) {
  const screen = new Screen(t, { columns, rows });
  const models = [
    { provider: "fixture", id: "main", reasoning: false },
    ...["A", "B"].map((suffix) => ({
      provider,
      id: shared + "variant-" + suffix,
      name: "中文 📋 " + suffix,
      reasoning: true,
    })),
  ];
  const config = {
    enabled: !locked,
    outputEnabled: false,
    appendLanguageInstruction: false,
    provider,
    model: models[1].id,
    thinkingLevel: "max",
  };
  const ctx = {
    ui: screen.ui,
    model: models[0],
    modelRegistry: { find: (provider, id) => models.find((m) => m.provider === provider && m.id === id) },
  };
  const controller = new AbortController(),
    changes = [];
  const { thinkingLevel } = modelCalls();
  let reads = 0;
  const options = {
    signal: controller.signal,
    keys: shortcuts().keys,
    onMount(redraw) {
      this.redraw = redraw;
    },
    getState: () => ({ config, locked, translator: translatorStatus(ctx, config, thinkingLevel) }),
    getModels: () => {
      reads++;
      return models;
    },
    thinkingLevel,
    onShortcut: (name) => changes.push(name),
    onChange(field, value) {
      changes.push({ field, value });
      if (field === "model") [config.provider, config.model] = value === "follow" ? [null, null] : value.split("/");
      else config[field] = value === "toggle" ? !config[field] : value;
    },
  };
  const done = showSettings(ctx, options, showPanel);
  await screen.settled();
  t.after(() => controller.abort());
  return { screen, controller, config, changes, done, reads: () => reads, options };
}

test("Settings and the model list show what distinguishes two long IDs, even after a resize", async (t) => {
  const { screen, changes, reads, done } = await harness(t, { columns: 240, rows: 45 });
  assert.match(screen.text, /variant-A/);
  assert.equal(reads(), 0);
  screen.clickOn("Model");
  assert.match(screen.text, /variant-B/);
  assert.equal(reads(), 1);
  for (const [columns, rows] of SIZES) {
    screen.resize(columns, rows);
    const view = await screen.settled();
    assert.ok(view.length <= rows && view.every((line) => visibleWidth(line) <= columns), `${columns} by ${rows}`);
    assert.ok(
      view.some((line) => line.includes("A")),
      view.join("\n"),
    );
    assert.ok(
      view.some((line) => line.includes("east")),
      view.join("\n"),
    );
  }
  assert.equal(reads(), 1);
  assert.deepEqual(changes, []);
  screen.press("escape", "escape");
  await done;
});

test("A 32-column tap opens clipped identifiers before writing anything; full IDs remain searchable", async (t) => {
  const { screen, config, changes } = await harness(t, { columns: 32, rows: 10 });
  screen.clickOn("Model");
  assert.deepEqual(changes, []);
  assert.match(screen.text, /Model/);
  screen.press("end");
  assert.match(screen.text, /variant-A|variant-\s*A/);
  screen.press("enter");
  assert.match(screen.text, /Model|model/);
  screen.press("/");
  screen.type("variant-B");
  const shown = screen.text;
  assert.match(shown, /variant-B/);
  screen.press("enter");
  assert.deepEqual(changes, []);
  screen.press("end");
  assert.match(screen.text, /high/);
  assert.deepEqual(changes, []);
  screen.press("enter");
  assert.equal(config.model, shared + "variant-B");
  assert.equal(config.provider, provider);
  assert.equal(changes.length, 1);
});

test("Switch help, locked input and actual thinking levels stay available without changing the main model", async (t) => {
  const { screen, config, changes, controller, done } = await harness(t, { locked: true });
  assert.match(screen.text, /LOCKED/);
  screen.clickOn("Input");
  assert.deepEqual(changes, []);
  screen.clickOn("about");
  assert.match(screen.text, /TRANSLATOR_DISABLE=1/);
  screen.press("escape");
  screen.clickOn("Output");
  assert.equal(config.outputEnabled, true);
  screen.clickOn("Thinking");
  assert.match(screen.text, /max\s+high/);
  screen.clickOn("low");
  assert.equal(config.thinkingLevel, "low");
  assert.equal(config.model, shared + "variant-A");
  controller.abort();
  await done;
  assert.doesNotMatch(screen.text, /Translator/);
});
