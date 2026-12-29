/** Pi's extension API as an extension sees it, recording what it registers and sends. Overrides replace single members. */
export function recordingPi(overrides = {}) {
  const handlers = new Map();
  const record = {
    commands: new Map(),
    tools: new Map(),
    providers: new Map(),
    shortcuts: new Map(),
    renderers: new Map(),
    entries: [],
    messages: [],
    userMessages: [],
  };
  const pi = {
    events: { on: () => () => undefined, emit: () => undefined },
    on: (name, handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    registerCommand: (name, command) => record.commands.set(name, command),
    registerTool: (tool) => record.tools.set(tool.name, tool),
    registerProvider: (provider, config) =>
      typeof provider === "string"
        ? record.providers.set(provider, config)
        : record.providers.set(provider.id, provider),
    unregisterProvider: (id) => record.providers.delete(id),
    registerShortcut: (key, shortcut) => record.shortcuts.set(key, shortcut),
    registerEntryRenderer: (type, renderer) => record.renderers.set(type, renderer),
    registerMessageRenderer: (type, renderer) => record.renderers.set(type, renderer),
    registerMarkdownTransformer: () => undefined,
    registerFlag: () => undefined,
    getFlag: () => undefined,
    getSettings: () => ({}),
    exec: async () => ({ code: 1, stdout: "", stderr: "not in this test", killed: false }),
    setModel: async () => true,
    sendMessage: (message, options) => record.messages.push({ message, options }),
    sendUserMessage: (content, options) => record.userMessages.push({ content, options }),
    appendEntry: (customType, data) => record.entries.push({ customType, data }),
    setSessionName: () => undefined,
    getActiveTools: () => [],
    getAllTools: () => [],
    ...overrides,
  };
  /** Runs the handlers of an event in order; the last answer counts. */
  const emit = async (name, event = {}, ctx = undefined) => {
    let answer;
    for (const handler of handlers.get(name) ?? []) answer = (await handler(event, ctx)) ?? answer;
    return answer;
  };
  return { pi, handlers, emit, ...record };
}

export const plainTheme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
  inverse: (text) => text,
  underline: (text) => text,
};

/**
 * A session context with a UI that records. `expire()` makes it throw as Pi's does once the session was replaced or Pi
 * reloaded; the `ui` somebody still holds goes on, as in Pi;
 * `answers` replaces dialogs, such as `{ confirm: () => false }`.
 */
export function recordingContext(cwd, { answers = {}, branch = [], ...overrides } = {}) {
  const record = { notices: [], statuses: [], questions: [], reloads: 0 };
  let live = true;
  const ui = {
    theme: plainTheme,
    notify: (message, level = "info") => void record.notices.push({ message, level }),
    setStatus: (key, value) => void record.statuses.push({ key, value }),
    confirm: async (title, message) => {
      record.questions.push({ title, message });
      return answers.confirm ? answers.confirm(title, message) : true;
    },
    select: async (title, options) => answers.select?.(title, options),
    input: async (title, value) => answers.input?.(title, value),
    custom: async () => undefined,
    setWidget: () => undefined,
    onTerminalInput: () => () => undefined,
  };
  const ctx = {
    cwd,
    mode: "tui",
    get hasUI() {
      if (!live) throw new Error("This extension ctx is stale");
      return true;
    },
    get ui() {
      if (!live) throw new Error("This extension ctx is stale");
      return ui;
    },
    sessionManager: {
      getSessionId: () => "session-1",
      getSessionFile: () => undefined,
      getBranch: () => branch,
      getEntries: () => branch,
    },
    modelRegistry: { getAvailable: () => [], find: () => undefined },
    isProjectTrusted: () => false,
    isIdle: () => true,
    waitForIdle: async () => undefined,
    reload: async () => {
      record.reloads++;
      live = false;
    },
  };
  Object.defineProperties(ctx, Object.getOwnPropertyDescriptors(overrides));
  return { ctx, record, expire: () => void (live = false) };
}
