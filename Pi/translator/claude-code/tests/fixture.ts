import { mock } from "claude-code/testing";
import { applySettings, DEFAULTS } from "../hooks/settings.js";

// `rows` is the journal's linked rows, the first `rowsFailures` asks for them
// failing; `surfaceIds` the transcript's ids for rows (absent: not stored yet),
// `storedAfter` how many asks miss them first.
type SurfaceIds = Record<string, { ids: string[]; text?: string }>;
function setup(
  on,
  options: {
    workerThrows?: boolean;
    failure?: boolean;
    truncated?: boolean;
    malformed?: boolean;
    nonzero?: boolean;
    unknown?: boolean;
    noPersist?: boolean;
    native?: boolean;
    toastThrows?: boolean;
    noModel?: boolean;
    translated?: boolean;
    inputTranslated?: boolean;
    beforeConfig?: (request: { sessionId: string; modes: Record<string, boolean> }) => Promise<void>;
    configFailureOnce?: boolean;
    storeFailureOnce?: boolean;
    rows?: object[];
    rowsFailures?: number;
    surfaceIds?: SurfaceIds;
    storedAfter?: number;
    surfaces?: string[];
    registerDeny?: string;
    fallbacks?: number;
  } = {},
) {
  const clock = mock.clock(on);
  // Detached output starts on a zero-delay dispatch; keep longer display timers
  // on the deterministic clock, but let immediate callbacks settle naturally.
  on("clock.after", { ms: 0 }, () => ({ value: undefined }));
  const calls = [],
    entered = [],
    reads = [],
    registered = [],
    opened = [],
    statuses = [],
    logs = [],
    store = new Map();
  let id = "session-a",
    model = "claude-opus-5-5";
  let configFailed = false,
    storeFailed = false,
    idAsks = 0,
    rowAsks = 0,
    finishes = 0;
  on("session.id", () => ({ value: id }));
  on("session.surfaces", () => ({ value: options.surfaces ?? [] }));
  on("session.model", () => {
    reads.push("model");
    return options.noModel ? { deny: "model unavailable" } : { value: model };
  });
  on("env.get", (_, e) => {
    reads.push("env");
    return { value: e.name === "HOME" ? "/test-home" : options.noPersist ? "1" : "0" };
  });
  on("store.get", (_, e) => {
    reads.push("store");
    return { value: store.get(e.key) };
  });
  on("store.set", (_, e) => {
    if (options.storeFailureOnce && !storeFailed) {
      storeFailed = true;
      return { deny: "fixture store failure" };
    }
    store.set(e.key, e.value);
    return { value: undefined };
  });
  on("ui.status", (_, e) => {
    statuses.push(e.text);
    return { value: undefined };
  });
  on("ui.toast", () => (options.toastThrows ? { deny: "UI unavailable" } : { value: undefined }));
  on("ui.log", (_, e) => {
    logs.push(e);
    return { value: undefined };
  });
  on("command.register", (_, e) => {
    registered.push(e.name);
    return options.registerDeny ? { deny: options.registerDeny } : { value: { command: e.name } };
  });
  on("ui.open", (_, e) => {
    opened.push(e);
    return { value: { isPlaced: true } };
  });
  on("ui.close", () => ({ value: undefined }));
  on("session.start", () => ({ cwd: "/work" }));
  on("classic.SessionStart", () => ({}));
  const prompts = []; // the text each prompt row was drawn with, beneath the mod
  on("ui.render", (_, e) => {
    if (e.component === "UserMessage") prompts.push(e.props.text);
    return {
      type: "Text",
      props: {},
      children: [e.component === "PromptHint" ? `${e.props.hint}${e.props.tail ?? ""}` : "Existing band"],
    };
  });
  const processRequest = async (_, e) => {
    const req = JSON.parse(e.init.stdin);
    calls.push(req);
    if (req.operation === "config") {
      await options.beforeConfig?.(req);
      if (options.configFailureOnce && !configFailed) {
        configFailed = true;
        return { deny: "fixture config failure" };
      }
    }
    if (options.workerThrows && req.operation === "input") return { deny: "worker broke" };
    const config = applySettings(DEFAULTS, req.modes);
    const result =
      req.operation === "config"
        ? { status: "config", config, persistent: !options.noPersist }
        : options.native && ["input", "output"].includes(req.operation)
          ? {
              status: "prepared",
              request: {
                model: config.claudeModel || req.model,
                prompt: "masked source",
                system: "isolated rules",
                effort: config.thinkingLevel,
                timeoutMs: 5000,
                maxTokens: 32000,
              },
              continuation: { fixture: true },
            }
          : // `fallbacks`: how many finishes ask again, on another model, before one translates.
            options.fallbacks !== undefined && req.operation === "finish"
            ? ++finishes <= options.fallbacks
              ? {
                  status: "prepared",
                  request: {
                    model: "sonnet",
                    prompt: "masked source",
                    system: "isolated rules",
                    effort: config.thinkingLevel,
                    maxTokens: 32000,
                  },
                  continuation: { fixture: finishes },
                }
              : {
                  status: "translated",
                  text: ENGLISH,
                  data: {
                    direction: "input",
                    sessionId: req.sessionId,
                    original: "请检查",
                    translated: ENGLISH,
                    requestId: INPUT_TRACE,
                  },
                }
            : options.failure || req.operation === "finish"
              ? { status: "failed", error: "offline" }
              : options.unknown
                ? { status: "unexpected" }
                : options.translated && req.operation === "output"
                  ? {
                      status: "translated",
                      text: TRANSLATED,
                      data: {
                        direction: "output",
                        sessionId: req.sessionId,
                        turnId: req.turnId,
                        original: req.text,
                        translated: TRANSLATED,
                        requestId: "trace-1",
                      },
                    }
                  : options.inputTranslated && req.operation === "input"
                    ? {
                        status: "translated",
                        text: ENGLISH,
                        data: {
                          direction: "input",
                          sessionId: req.sessionId,
                          original: req.text,
                          translated: ENGLISH,
                          requestId: INPUT_TRACE,
                        },
                      }
                    : req.operation === "link"
                      ? { status: "linked", persisted: true }
                      : req.operation === "rows"
                        ? ++rowAsks > (options.rowsFailures ?? 0)
                          ? { status: "rows", rows: options.rows ?? [] }
                          : { status: "failed", error: "fixture rows failure" }
                        : req.operation === "ids"
                          ? (() => {
                              const stored = ++idAsks > (options.storedAfter ?? 0) ? (options.surfaceIds ?? {}) : {};
                              return {
                                status: "ids",
                                rows: req.rows.filter((row) => stored[row]).map((row) => ({ row, ...stored[row] })),
                                missing: req.rows.filter((row) => !stored[row]),
                              };
                            })()
                          : { status: "skipped", text: req.text };
    return {
      value: {
        exitCode: options.failure || options.nonzero ? 1 : 0,
        stdout: options.malformed ? "{broken" : JSON.stringify(result),
        stderr: "",
        isStdoutTruncated: !!options.truncated,
        isStderrTruncated: false,
      },
    };
  };
  on("process.run", processRequest);
  on("process.spawn", async function* ($, e) {
    const result = await processRequest($, { init: { stdin: e.input } });
    if (result.deny) throw new Error(result.deny);
    if (result.value.isStdoutTruncated) throw new Error("fixture truncated worker");
    yield { stream: "stdout" as const, text: result.value.stdout };
    return { value: { code: result.value.exitCode, signal: null } };
  });
  on("prompt.submit", (_, e) => {
    entered.push(e);
    return { text: e.text };
  });
  on("turn.complete", (_, e) => ({ text: e.answer }));
  return {
    clock,
    calls,
    entered,
    reads,
    registered,
    opened,
    statuses,
    logs,
    store,
    prompts,
    switchSession: (next = "session-b") => {
      id = next;
    },
    switchModel: (next: string) => {
      model = next;
    },
  };
}
const prompt = { text: "请检查", wait: false, origin: { kind: "composer" } } as const;
// /translator as the person runs it on the main screen; the engine stamps origin and presentation.
const translatorCommand = (args: string) => ({
  command: "translator",
  args,
  origin: prompt.origin,
  presentation: { isFullscreen: false, columns: 100 },
});
const TRANSLATED = "保留这个回答。";
const ENGLISH = "Please check.";
const INPUT_TRACE = "test-input-trace";
const finish = {
  turnId: "final-turn",
  reason: "answer",
  answer: "Keep this answer.",
  durationMs: 1,
  isAborted: false,
} as const;

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

export { setup, prompt, translatorCommand, TRANSLATED, ENGLISH, INPUT_TRACE, finish, deferred };
