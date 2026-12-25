import { stat } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { plainText } from "../kit/text.ts";
import { UserGestures } from "./gestures.ts";
import { PageActivity } from "./page-activity.ts";
import type { PausedRequest } from "./page-events.ts";
import { PageControls } from "./page-input.ts";
import { PageProblems } from "./page-problems.ts";
import { PageQuestions } from "./page-questions.ts";
import { PageReplies, REPLIES_BINDING, type PageMarks, type PagePassage } from "./page-replies.ts";
import { BINDING, DESCRIPTION, pageReport, pageScript } from "./page-script.ts";
import { PageServer } from "./page-server.ts";
import { HANG_MS, unanswered, type PageSession } from "./page-session.ts";
import { PageStorage } from "./page-storage.ts";
import { Screencast, type FrameSize, type ShowFrame } from "./screencast.ts";
import { hearWindow, windowGesture, WINDOW_INPUT, windowSize } from "./window.ts";

/** What a page does that concerns someone outside it. Each needs a click or key of the user just before. */
export interface PageEvents {
  send(text: string): void;
  copy(text: string): void;
  /** An address outside the page: of a link the user pressed, or one they said yes to. */
  open(url: string): void;
  notice(text: string): void;
  /** There is a yes-or-no question for the user, or none any more. */
  question(): void;
  caret(): void;
  quote(passage: PagePassage, aside: boolean): void;
  marks(): PageMarks;
  closed?(): void;
}

interface PageOptions {
  readonly window?: boolean;
  readonly online: boolean;
  readonly scale: number;
  readonly appearance: "dark" | "light";
  readonly stateFile: string;
  readonly events: PageEvents;
}

interface PageDescription {
  readonly width: number;
  readonly height: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly text: string;
}

const LOAD_MS = 10_000;
/** A page has this long to save its storage when it closes. One that hangs would never be done. */
const CLOSE_MS = 1000;
const HANGS = "The page does not respond.";
const MAX_SENT = 32_000;
/** The beginning of a document for a model that sees no pictures. */
const MAX_DOCUMENT_TEXT = 6000;

/** Changes whenever the file does; empty when it is gone. */
const stampOf = (file: string): Promise<string> =>
  stat(file).then(
    ({ mtimeMs, size }) => `${mtimeMs}:${size}`,
    () => "",
  );

/** One file in a window of its own in the private Chrome: what the page shows, and what the user does to it. */
export class FilePage {
  readonly file: string;
  readonly #options: PageOptions;
  readonly #session: PageSession;
  readonly #server: PageServer;
  readonly #problems: PageProblems;
  readonly #storage: PageStorage;
  readonly #questions: PageQuestions;
  readonly #gestures = new UserGestures();
  readonly #frames = new Set<string>();
  readonly controls: PageControls;
  readonly replies: PageReplies;
  readonly activity: PageActivity;
  readonly #screencast: Screencast;
  readonly #unlisten: () => void;
  #restore: string | undefined;
  /** The file as it was loaded; undefined before that. */
  #stamp: string | undefined;
  #check: ReturnType<typeof setTimeout> | undefined;
  #marksPending = false;
  #toolbarOpen = false;
  #refreshing: Promise<boolean> | undefined;
  /** Settles when Chrome is done with a picture: a new size or document before that would leave it without an answer. */
  #captured: Promise<unknown> = Promise.resolve();
  #width = 1200;
  #height = 800;
  #windowScale: number | undefined;
  #caret: { x: number; y: number } | undefined;
  #closing = false;
  #stuck = false;

  private constructor(session: PageSession, file: string, options: PageOptions) {
    this.file = file;
    this.#session = session;
    this.#options = options;
    this.#server = new PageServer(file, {
      online: options.online,
      problem: (message) => this.#problems.add(message),
      leave: (address) => this.#leave(address),
    });
    this.#problems = new PageProblems(this.#server.address);
    this.#storage = new PageStorage(options.stateFile);
    this.#questions = new PageQuestions({
      session,
      server: this.#server,
      gestures: this.#gestures,
      problems: this.#problems,
      events: options.events,
      seen: () => this.#screencast.running,
    });
    this.replies = new PageReplies(session, file, {
      events: options.events,
      // In a window the user's keys do not come through here, and our script tells them from made-up ones.
      recent: () => options.window === true || this.#gestures.recent,
      caret: (value) => {
        this.#cursor(value);
        // A comment is typed to the chat: the page may not take its keys for a wish to send something.
        this.controls.field = false;
      },
    });
    const hooks = { save: () => this.#save(), hangs: () => this.#hangs() };
    this.activity = new PageActivity(session, hooks, !!options.window);
    this.#screencast = new Screencast(session, () => this.#gestures.idleMs);
    this.controls = new PageControls(
      session,
      this.#gestures,
      () => {
        this.#screencast.input();
        this.#monitor();
      },
      () => this.replies.selection(),
    );
    this.#unlisten = session.listenTo({
      "Fetch.requestPaused": (paused) => void this.#request(paused).catch(() => undefined),
      "Page.screencastFrame": (frame) => {
        this.#screencast.frame(frame);
        this.#monitor();
      },
      "Page.frameAttached": ({ frameId }) => this.#frames.add(frameId),
      "Page.frameDetached": ({ frameId }) => this.#frames.delete(frameId),
      "Page.frameStoppedLoading": ({ frameId }) => {
        if (frameId === session.target) session.loaded();
      },
      "Page.javascriptDialogOpening": ({ type, message }) => this.#questions.dialog(type, message),
      // In a window of its own Chrome asks the user itself.
      "Page.javascriptDialogClosed": () => options.window && this.#questions.answered(),
      "Page.fileChooserOpened": () =>
        options.events.notice("Choosing a file works only in your browser. Click Open to use the page there."),
      "Runtime.bindingCalled": ({ name, payload }) => {
        if (name === WINDOW_INPUT && options.window) windowGesture(this.#gestures, payload);
        else if (name === REPLIES_BINDING) this.replies.heard(payload);
        else if (name === BINDING) this.#report(payload);
      },
      "Inspector.detached": () => options.events.closed?.(),
      "Runtime.exceptionThrown": ({ exceptionDetails }) => this.#problems.exception(exceptionDetails),
      "Runtime.consoleAPICalled": ({ type, args }) => {
        if (type === "error") this.#problems.console(args);
      },
      "Log.entryAdded": ({ entry }) => this.#problems.logged(entry),
      "Inspector.targetCrashed": () => this.#stop("The page stopped."),
      "Browser.ended": () => {
        this.#stop("The page stopped.");
        options.events.closed?.();
      },
    });
  }

  static async open(session: PageSession, file: string, options: PageOptions): Promise<FilePage> {
    const page = new FilePage(session, file, options);
    try {
      await page.#prepare();
    } catch (error) {
      page.#unlisten();
      await session.closeWindow();
      throw error;
    }
    return page;
  }

  ownsFrame(frameId: string): boolean {
    return !this.closed && (this.#session.target === frameId || this.#frames.has(frameId));
  }

  get closed(): boolean {
    return this.#closing || !this.#session.open;
  }

  /** Whether loading the page again would lose something the user did in it. */
  get inUse(): boolean {
    return this.#gestures.used && !this.closed;
  }

  /** Its file never finished loading, because a script in it does not return. */
  get stuck(): boolean {
    return this.#stuck;
  }

  get reader(): boolean {
    return this.#server.reader;
  }

  get problems(): readonly string[] {
    return this.#problems.list;
  }

  /** The page waits for the answer to a question and does nothing else. */
  get waiting(): boolean {
    return this.#session.waiting;
  }

  get question(): string | undefined {
    return this.#questions.text;
  }

  get leaving(): number | undefined {
    return this.#questions.leaving;
  }

  get holdsEscape(): boolean {
    return !this.closed && (this.replies.open || (this.reader && this.#toolbarOpen));
  }

  get caret(): { x: number; y: number } | undefined {
    return this.#caret;
  }

  async stale(): Promise<boolean> {
    return this.#stamp !== (await stampOf(this.file));
  }

  /** Whether the page still runs. One that does not is closed: nothing but a new window brings it back. */
  async responds(): Promise<boolean> {
    // An intentionally suspended script is not a hung one.
    if (this.waiting || !this.activity.active) return !this.closed;
    // Any answer will do, also that the document just changed.
    const answered = await this.#session.call("Runtime.evaluate", { expression: "0" }, HANG_MS).then(
      () => true,
      (error) => !unanswered(error),
    );
    if (!answered && !this.waiting && this.activity.active) this.#hangs();
    return !this.closed;
  }

  /** Loads the file if it changed since the last time; says whether it did. Callers at the same time share one load. */
  refresh(): Promise<boolean> {
    this.#refreshing ??= (async () => {
      if (!(await this.stale())) return false;
      await this.load();
      return true;
    })().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  load(): Promise<void> {
    return this.activity.hold(() => this.#load());
  }

  async #load(): Promise<void> {
    await this.settle();
    await this.#captured;
    this.#gestures.reset();
    this.controls.field = false;
    this.#toolbarOpen = false;
    this.#problems.clear();
    this.#stamp = await stampOf(this.file);
    if (!(await this.#session.navigate(this.#server.address, LOAD_MS, HANG_MS / 2, () => this.responds()))) {
      if (this.closed) throw this.#hangs(true);
      this.#problems.add(`Still loading after ${LOAD_MS / 1000} seconds.`);
    }
    if (!(await this.responds())) throw this.#hangs(true);
    // A page that clears its storage and reloads must not get the old one back.
    if (this.#restore) await this.#install({});
    // Skip the opening card on a quick read; long reads can show progress without holding up the stream.
    if (this.reader) await this.#session.evaluate("globalThis.documentVisible", 250).catch(() => undefined);
  }

  async resize(width: number, height: number): Promise<void> {
    if (width === this.#width && height === this.#height && this.#stamp !== undefined) return;
    await this.#captured;
    const metrics = { width, height, deviceScaleFactor: 0, mobile: false };
    await this.#session.call("Emulation.setDeviceMetricsOverride", metrics);
    this.#width = width;
    this.#height = height;
  }

  async appearance(value: "dark" | "light"): Promise<void> {
    await this.#session.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  }

  /** Lets a document scale itself; false for a page, which its viewer scales as a whole. */
  zoom(steps: number): boolean {
    if (!this.#server.reader) return false;
    this.#screencast.input();
    const event = `dispatchEvent(new CustomEvent("pi:zoom", { detail: ${Math.trunc(steps)} }))`;
    void this.#session.evaluate(event).catch(() => undefined);
    return true;
  }

  async refreshMarks(): Promise<void> {
    this.#marksPending = !this.activity.active;
    if (!this.#marksPending) await this.activity.hold(() => this.replies.refresh());
  }

  /** Sends every new picture of the page to `frame`, beginning with one at once. */
  async show(size: FrameSize, frame: ShowFrame): Promise<void> {
    this.#gestures.shown();
    await this.activity.display(true);
    if (this.#marksPending && this.activity.shown && !this.closed) await this.refreshMarks();
    if (this.activity.shown && !this.closed) await this.#screencast.start(size, frame);
  }

  /** Save before freezing: the next view resumes the same document, including its scripts. */
  async hide(): Promise<void> {
    clearTimeout(this.#check);
    this.#check = undefined;
    this.#gestures.hidden();
    this.#questions.hidden();
    if (!this.#session.open) return;
    await Promise.allSettled([
      this.#screencast.stop(),
      this.#closing ? this.activity.finish() : this.activity.display(false),
    ]);
  }

  async #save(): Promise<void> {
    if (this.#stamp !== undefined) await this.#storage.save(this.#session).catch(() => undefined);
  }

  /** Only the artifact report needs a settled picture. The terminal can follow the page from the first paint. */
  drawn(): Promise<void> {
    return this.activity.hold(() => this.#session.drawn(this.reader));
  }

  /** A picture of the view with one pixel per CSS pixel, without the empty space below a short page. */
  picture(): Promise<string> {
    const picture = this.activity.hold(async () => {
      const data = await this.#session.picture(this.#width, this.#height, this.#windowScale ?? this.#options.scale);
      // Chrome drops frames during capture. Start over with the page as it is now.
      await this.#screencast.restart();
      return data;
    });
    this.#captured = picture.catch(() => undefined);
    return picture;
  }

  describe(): Promise<PageDescription> {
    return this.activity.hold(() => this.#describe());
  }

  async #describe(): Promise<PageDescription> {
    if (this.#options.window) [this.#width, this.#height, this.#windowScale] = await windowSize(this.#session);
    const { text: shown, ...size } =
      await this.#session.inspect<Omit<PageDescription, "width" | "height">>(DESCRIPTION);
    const written = this.reader ? await this.#session.evaluate<unknown>("globalThis.documentText?.()") : undefined;
    const text = typeof written === "string" ? written.slice(0, MAX_DOCUMENT_TEXT) : shown;
    return { width: this.#width, height: this.#height, ...size, text: plainText(text) };
  }

  async answer(accept: boolean): Promise<void> {
    await this.#questions.answer(accept);
    await this.activity.update();
  }

  /** For a document that is about to go: what it asks is answered with no, and so is what it asks from here on. */
  async settle(): Promise<void> {
    this.#gestures.expire();
    await this.answer(false);
  }

  /** Whether the user did something that lets the page send or save; otherwise it is told why not. */
  async grants(act: "send" | "save"): Promise<boolean> {
    const { yes, objection } = await this.#gestures.allows(act);
    if (yes) return true;
    const refusal =
      objection ??
      `Nothing was ${act === "send" ? "sent" : "saved"}: that takes a click on something in the page, or a key in one of its fields.`;
    this.#problems.add(refusal);
    if (!objection) this.#options.events.notice(refusal);
    return false;
  }

  async close(): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    if (!this.#session.open) return;
    const settled = this.settle()
      .catch(() => undefined)
      .then(() => this.hide());
    await Promise.race([settled, pause(CLOSE_MS, undefined, { ref: false })]);
    this.#unlisten();
    await this.#session.closeWindow();
    this.#session.end("The page is closed.");
  }

  async #prepare(): Promise<void> {
    const session = this.#session;
    await Promise.all([
      ...["Page.enable", "Runtime.enable", "Log.enable"].map((method) => session.call(method)),
      session.call("Fetch.enable", { patterns: [{ urlPattern: "*" }] }),
      session.call("Runtime.addBinding", { name: BINDING }),
      this.replies.install(),
      ...(this.#options.window ? [hearWindow(session)] : []),
      session.call("Emulation.setFocusEmulationEnabled", { enabled: true }),
      session.call("Page.setInterceptFileChooserDialog", { enabled: true }),
      this.appearance(this.#options.appearance),
    ]);
    const state = this.#storage.read();
    await this.#install(state);
  }

  /** Only a new window brings such a page back, and as long as this one is open it keeps a processor busy. */
  #hangs(loading = false): Error {
    this.#stuck ||= loading;
    if (!this.closed) {
      this.#problems.add("The page does not respond: a script may be running in an endless loop.");
      this.#stop(HANGS);
    }
    return new Error(HANGS);
  }

  /** Check once after a burst of input or paint, even if a stuck script never paints again. No idle polling. */
  #monitor(): void {
    if (this.#check || !this.#screencast.running) return;
    this.#check = setTimeout(() => {
      this.#check = undefined;
      void this.responds().catch(() => undefined);
    }, HANG_MS / 2).unref();
  }

  #stop(reason: string): void {
    if (!this.#session.open && this.#closing) return;
    this.#closing = true;
    clearTimeout(this.#check);
    this.#screencast.drop();
    this.#questions.drop();
    this.#session.end(reason);
    this.#unlisten();
    void this.#session.closeWindow();
    this.#options.events.notice(reason);
  }

  /** The script every document of the page starts with; `state` fills an empty localStorage. */
  async #install(state: Readonly<Record<string, string>>): Promise<void> {
    if (this.#restore !== undefined)
      await this.#session.call("Page.removeScriptToEvaluateOnNewDocument", { identifier: this.#restore });
    const source = pageScript(state);
    const { identifier } = await this.#session.call<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", {
      source,
    });
    this.#restore = Object.keys(state).length ? identifier : undefined;
    if (this.#restore) this.#server.inform();
  }

  async #request(paused: PausedRequest): Promise<void> {
    const { method, ...answer } = await this.#server.answer(paused, this.#session.target);
    await this.#session.call(method, { requestId: paused.requestId, ...answer });
  }

  #leave(address: string): void {
    void this.#questions.leave(address).catch(() => undefined);
  }

  #report(payload: unknown): void {
    const report = pageReport(payload);
    if (!report) return;
    const { type, value } = report;
    const { events } = this.#options;
    if (type === "toolbar") this.#toolbarOpen = this.reader && value === "open";
    else if (type === "open") this.#leave(value);
    else if (type === "send") void this.#send(plainText(value).trim()).catch(() => undefined);
    else if (type === "copy") {
      if (this.#gestures.recent) events.copy(value);
    } else this.#cursor(value);
  }

  #cursor(value: string): void {
    const at = /^(-?\d+),(-?\d+)$/.exec(value);
    this.#caret = at ? { x: Number(at[1]), y: Number(at[2]) } : undefined;
    this.controls.field = value !== "";
    this.#options.events.caret();
  }

  async #send(message: string): Promise<void> {
    if (!message || !(await this.grants("send"))) return;
    const { events } = this.#options;
    if (message.length > MAX_SENT)
      events.notice(`The page tried to send ${message.length} characters; at most ${MAX_SENT} fit in a message.`);
    else events.send(message);
  }
}
