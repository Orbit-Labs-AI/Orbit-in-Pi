import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  createCodemodeExtension,
  createEventBus,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { plainTheme } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { readJson, readLines, setEnv, tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import antigravity from "../../src/extension.ts";
import {
  PI_METRICS_AGENT_EVENT_V2,
  PI_METRICS_CAPABILITIES,
  PI_METRICS_CAPABILITIES_CONTRACT,
} from "../../src/metrics/contract.ts";
import { ACTIVITY_WIDGET_KEY } from "../../src/transcript/widget.ts";
import { AgyData } from "./agy-data.mjs";
import { MockAgy } from "./agy.mjs";

export const ACCOUNT = "antigravity-1";
const NEON = "gemini-4-neon";

/** What Pi stores for a provider that was signed in to with /login. */
export const SIGNED_IN = { type: "oauth", access: "agy", refresh: "agy", expires: Number.MAX_SAFE_INTEGER };

const textOf = ({ content = "" }) =>
  typeof content === "string"
    ? content
    : content.map((block) => block.text ?? `[${block.name ?? block.type}]`).join("");

/** Pi's interface with nobody in front of it: it notes what it is shown, and `answers` replies to dialogs. */
class Interface {
  notices = [];
  dialogs = [];
  widgets = new Map();
  statuses = new Map();
  #keys = new Set();

  constructor(answers) {
    this.answers = answers;
    const asked =
      (kind) =>
      async (title, ...rest) => {
        this.dialogs.push({ kind, title, options: rest[0], signal: rest.at(-1)?.signal });
        return this.answers[kind]?.(title, ...rest);
      };
    const known = {
      theme: plainTheme,
      notify: (message, level = "info") => this.notices.push({ message, level }),
      select: asked("select"),
      confirm: asked("confirm"),
      input: asked("input"),
      custom: async () => undefined,
      setWidget: (key, lines) => (lines ? this.widgets.set(key, lines) : this.widgets.delete(key)),
      setStatus: (key, text) => (text ? this.statuses.set(key, text) : this.statuses.delete(key)),
      onTerminalInput: (handler) => {
        this.#keys.add(handler);
        return () => this.#keys.delete(handler);
      },
    };
    this.context = new Proxy(known, { get: (target, name) => target[name] ?? (() => undefined) });
  }

  press(data) {
    for (const handler of this.#keys) handler(data);
  }

  get text() {
    return this.notices.map(({ message }) => message).join("\n");
  }
}

/**
 * Pi in this process, with the plugin as Pi loads it: its real agent loop, sessions, codemode and commands. AGY is
 * MockAgy, and `others` answers for another provider's model. No terminal and no network.
 */
export class PiWithAgy {
  static async start(t, options = {}) {
    const {
      scenario = {},
      accounts = [ACCOUNT],
      signIns = accounts,
      settings = {},
      model = `${ACCOUNT}/${NEON}`,
      answers = {},
      files = {},
      env = {},
    } = options;
    const root = tempDir(t, "pi-agy-");
    const pi = new PiWithAgy();
    Object.assign(pi, {
      root,
      home: join(root, "home"),
      agentDir: join(root, "agent"),
      project: join(root, "project"),
      mode: options.mode ?? "tui",
      extensions: options.extensions ?? [],
      piSettings: options.piSettings ?? {},
      wanted: model,
      agy: new MockAgy(t, { database: true, ...scenario }),
      bus: createEventBus(),
      ui: new Interface(answers),
      errors: [],
    });
    for (const folder of [pi.home, pi.agentDir, pi.project]) mkdirSync(folder);
    writeFiles(pi.agentDir, {
      "auth.json": Object.fromEntries(signIns.map((id) => [id, SIGNED_IN])),
      "pi-antigravity/config.json": {
        accounts: { list: accounts.map((id) => ({ id, label: id })) },
        ...settings,
      },
      ...files,
    });
    setEnv(t, { HOME: pi.home, PI_CODING_AGENT_DIR: pi.agentDir, AGY_BIN: pi.agy.binary, ...env });
    pi.others = fauxProvider({ provider: "other", models: [{ id: "other-model", contextWindow: 1_000_000 }] });
    const session = pi.newSessionFile();
    for (const message of options.history ?? []) session.appendMessage(message);
    await pi.open(session);
    t.after(() => pi.close());
    return pi;
  }

  newSessionFile() {
    return SessionManager.create(this.project, join(this.root, "sessions"));
  }

  async open(sessionManager = this.newSessionFile()) {
    const create = async ({ cwd, agentDir, sessionManager: manager, sessionStartEvent }) => {
      const modelRuntime = await ModelRuntime.create({
        authPath: join(agentDir, "auth.json"),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      modelRuntime.registerNativeProvider(this.others.provider);
      const services = await createAgentSessionServices({
        cwd,
        agentDir,
        modelRuntime,
        settingsManager: SettingsManager.inMemory({
          defaultTools: ["read", "bash", "codemode"],
          compaction: { enabled: false },
          retry: { enabled: false },
          ...this.piSettings,
        }),
        resourceLoaderOptions: {
          eventBus: this.bus,
          extensionFactories: [createCodemodeExtension({ mode: "on" }), ...this.extensions, antigravity],
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
        },
      });
      const { extensions, errors } = services.resourceLoader.getExtensions();
      assert.deepEqual(errors, [], "every extension loads");
      assert.ok(extensions.length);
      const [provider, id] = this.wanted.split("/");
      const known = manager.getBranch().some(({ type }) => type === "model_change");
      return {
        ...(await createAgentSessionFromServices({
          services,
          sessionManager: manager,
          ...(sessionStartEvent ? { sessionStartEvent } : {}),
          ...(known ? {} : { model: modelRuntime.getModel(provider, id) }),
        })),
        services,
        diagnostics: services.diagnostics,
      };
    };
    this.runtime = await createAgentSessionRuntime(create, {
      cwd: this.project,
      agentDir: this.agentDir,
      sessionManager,
    });
    this.runtime.setRebindSession((session) => this.#bind(session));
    await this.#bind(this.session);
  }

  #bind(session) {
    const { runtime } = this;
    session.subscribe((event) => {
      if (event.type === "message_update") this.writing = textOf(event.message);
    });
    return session.bindExtensions({
      mode: this.mode,
      ...(this.mode === "tui" ? { uiContext: this.ui.context } : {}),
      onError: ({ event, error }) => this.errors.push(`${event}: ${error}`),
      commandContextActions: {
        waitForIdle: () => session.waitForIdle(),
        newSession: (options) => runtime.newSession(options),
        fork: (entryId, options) => runtime.fork(entryId, options),
        navigateTree: (id, options) => session.navigateTree(id, options),
        switchSession: (path, options) => runtime.switchSession(path, options),
        reload: () => session.reload(),
      },
    });
  }

  /** The user quits Pi and opens the session again: another process of Pi, and of agy. */
  async restart(scenario) {
    const file = this.session.sessionFile;
    await this.close();
    if (scenario) this.agy.play({ database: true, ...scenario });
    await this.open(SessionManager.open(file));
  }

  /** Pi quits. */
  async close() {
    const { runtime } = this;
    this.runtime = undefined;
    await runtime?.dispose();
    assert.deepEqual(this.errors.splice(0), [], "no extension failed");
  }

  get session() {
    return this.runtime.session;
  }

  get sessionId() {
    return this.session.sessionId;
  }

  /** What AGY stores for an account. */
  data(account = ACCOUNT) {
    return new AgyData(join(this.accountHome(account), ".gemini", "antigravity-cli"));
  }

  accountHome(account = ACCOUNT) {
    return join(this.agentDir, "pi-antigravity", "accounts", account);
  }

  /** The user sends a prompt or a command, and Pi works until it is idle again. */
  async ask(text, options) {
    this.writing = "";
    await this.session.prompt(text, options);
    await this.session.waitForIdle();
    return this.answer;
  }

  /** What the user types while Pi works. */
  async say(text, options = {}) {
    await this.session.prompt(text, { streamingBehavior: "steer", ...options });
  }

  /** The messages of the session in short: who said what. */
  get conversation() {
    return this.session.messages
      .filter(({ role }) => role !== "system")
      .map((message) => `${message.role === "custom" ? message.customType : message.role}: ${textOf(message)}`);
  }

  get replies() {
    return this.session.messages.filter(({ role }) => role === "assistant");
  }

  get answer() {
    const last = this.replies.at(-1);
    return last && textOf(last);
  }

  /** The records Pi has stored in the session, of one kind if it is named. */
  entries(customType) {
    const all = this.session.sessionManager.getEntries();
    return customType ? all.filter((entry) => entry.customType === customType).map(({ data }) => data) : all;
  }

  get events() {
    return this.entries("antigravity-event");
  }

  /** The record of a message the user sent. */
  promptEntry(text) {
    return this.entries().find((entry) => entry.message?.role === "user" && textOf(entry.message) === text);
  }

  use(model) {
    const [provider, ...id] = model.split("/");
    return this.session.setModel(this.session.modelRuntime.getModel(provider, id.join("/")));
  }

  /** Stands in for the plugin pi-metrics: announces what it takes, and returns what it gets from then on. */
  metrics() {
    const observed = [];
    this.bus.emit(PI_METRICS_CAPABILITIES, {
      contract: PI_METRICS_CAPABILITIES_CONTRACT,
      observations: [PI_METRICS_AGENT_EVENT_V2],
    });
    this.bus.on(PI_METRICS_AGENT_EVENT_V2, (observation) => void observed.push(observation));
    return observed;
  }

  /** What stands above the editor. */
  get widget() {
    return this.ui.widgets.get(ACTIVITY_WIDGET_KEY) ?? [];
  }

  /** An answer of the other provider's model. */
  text(content) {
    return fauxAssistantMessage(content);
  }

  /** The other provider's next answers. */
  otherSays(...answers) {
    this.others.appendResponses(answers.map((answer) => fauxAssistantMessage(answer)));
  }

  /** What stands in a file of the plugin's state folder. */
  state(name) {
    return readJson(join(this.agentDir, "pi-antigravity", name));
  }

  get bindings() {
    return this.state("sessions.json");
  }

  binding(account = ACCOUNT) {
    return this.bindings[`${this.sessionId}::${account}`];
  }

  lines(name) {
    return readLines(join(this.agentDir, "pi-antigravity", name));
  }

  /** Waits until the reply that is being written holds a text. */
  wrote(text) {
    return until(() => this.writing.includes(text), `"${text}" in the reply`);
  }

  asked(method, count) {
    return this.agy.asked(method, count);
  }

  noticed(text) {
    return until(
      () => this.ui.text.includes(text),
      () => `the notice "${text}"; there were:\n${this.ui.text}`,
    );
  }
}
