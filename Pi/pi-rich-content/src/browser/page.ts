import { stat } from "node:fs/promises";
import { plainText } from "../kit/text.ts";
import type { Chrome } from "./chrome.ts";
import { UserGestures } from "./gestures.ts";
import type { PausedRequest } from "./page-events.ts";
import { PageControls } from "./page-input.ts";
import { oneLine, PageProblems } from "./page-problems.ts";
import { BINDING, DESCRIPTION, DRAWN, EXTENT, pageReport, pageScript } from "./page-script.ts";
import { PageServer } from "./page-server.ts";
import { PageSession } from "./page-session.ts";
import { PageStorage } from "./page-storage.ts";
import { topOfPng } from "./png.ts";
import { Screencast, type FrameSize, type ShowFrame } from "./screencast.ts";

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
}

interface PageOptions {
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
const READER_MS = 20_000;
/** A page that does not answer for this long is stuck in a script. */
const HANG_MS = 5000;
const PICTURE_MS = 4000;
const MIN_PICTURE = 120;
const MAX_SENT = 32_000;
/** The beginning of a document for a model that sees no pictures. */
const MAX_DOCUMENT_TEXT = 6000;
/** An address in a question is shown this far; beyond it the question says how long it is. */
const MAX_ADDRESS = 400;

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
  readonly #gestures = new UserGestures();
  readonly #frames = new Set<string>();
  readonly controls: PageControls;
  readonly #screencast: Screencast;
  readonly #unlisten: () => void;
  #script: string | undefined;
  /** The file as it was loaded; undefined before that. */
  #stamp: string | undefined;
  #loaded: (() => void) | undefined;
  #check: ReturnType<typeof setTimeout> | undefined;
  #refreshing: Promise<boolean> | undefined;
  /** Settles when Chrome is done with a picture: a new size or document before that would leave it without an answer. */
  #captured: Promise<unknown> = Promise.resolve();
  #width = 1200;
  #height = 800;
  #question: string | undefined;
  /** An address the page wants to open and no link the user pressed leads to, and since when they are asked about it. */
  #leaving: { readonly address: string; readonly since: number } | undefined;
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
      leave: (address) => void this.#leave(address).catch(() => undefined),
    });
    this.#problems = new PageProblems(this.#server.address);
    this.#storage = new PageStorage(options.stateFile);
    this.controls = new PageControls(session, this.#gestures);
    this.#screencast = new Screencast(session, () => this.#gestures.idleMs);
    this.#unlisten = session.listenTo({
      "Fetch.requestPaused": (paused) => void this.#request(paused).catch(() => undefined),
      "Page.screencastFrame": (frame) => this.#screencast.frame(frame),
      "Page.frameAttached": ({ frameId }) => this.#frames.add(frameId),
      "Page.frameDetached": ({ frameId }) => this.#frames.delete(frameId),
      // Not the load event: a page that tries to go elsewhere while it loads never gets one.
      "Page.frameStoppedLoading": ({ frameId }) => {
        if (frameId === session.target) this.#loaded?.();
      },
      "Page.javascriptDialogOpening": ({ type, message }) => this.#dialog(type, message),
      "Page.fileChooserOpened": () => options.events.notice("Choosing a file works only in the browser."),
      "Runtime.bindingCalled": ({ payload }) => this.#report(payload),
      "Runtime.exceptionThrown": ({ exceptionDetails }) => this.#problems.exception(exceptionDetails),
      "Runtime.consoleAPICalled": ({ type, args }) => {
        if (type === "error") this.#problems.console(args);
      },
      "Log.entryAdded": ({ entry }) => this.#problems.logged(entry),
      "Inspector.targetCrashed": () => this.#stop("The page stopped."),
      "Browser.ended": () => this.#stop("The page stopped."),
    });
  }

  static async open(chrome: Chrome, file: string, options: PageOptions): Promise<FilePage> {
    const session = await PageSession.open(chrome);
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
    if (this.#question !== undefined || !this.#leaving) return this.#question;
    const { address } = this.#leaving;
    const long = address.length > MAX_ADDRESS ? ` of ${address.length} characters` : "";
    return `Let the page open this address${long}? ${address.slice(0, MAX_ADDRESS)}`;
  }

  /** Since when the user is asked about an address. A key that was meant for the page must not say yes to one. */
  get leaving(): number | undefined {
    return this.#question === undefined ? this.#leaving?.since : undefined;
  }

  get caret(): { x: number; y: number } | undefined {
    return this.#caret;
  }

  async stale(): Promise<boolean> {
    return this.#stamp !== (await stampOf(this.file));
  }

  /** Whether the page still runs. One that does not is closed: nothing but a new window brings it back. */
  async responds(): Promise<boolean> {
    // While the page waits for an answer its scripts stand still, as they should.
    if (this.waiting) return true;
    // Any answer will do, also that the document just changed.
    const answered = await this.#session.call("Runtime.evaluate", { expression: "0" }, HANG_MS).then(
      () => true,
      (error) => !/did not answer/.test(String(error)),
    );
    if (!answered && !this.closed && !this.waiting) {
      this.#problems.add("The page does not respond: a script may be running in an endless loop.");
      this.#stop("The page does not respond.");
    }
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

  async load(): Promise<void> {
    await this.settle();
    await this.#captured;
    this.#gestures.reset();
    this.controls.field = false;
    this.#problems.clear();
    this.#stamp = await stampOf(this.file);
    const loaded = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), LOAD_MS);
      this.#loaded = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });
    await this.#session.call("Page.navigate", { url: this.#server.address });
    // A script that never returns also holds the load event back; asking the page tells it from a slow library.
    const alive = this.responds();
    if (!(await Promise.race([loaded, alive.then((answered) => (answered ? loaded : false))]))) {
      if (this.closed) throw this.#hangs();
      this.#problems.add(`Still loading after ${LOAD_MS / 1000} seconds.`);
    }
    await this.#session.evaluate(DRAWN).catch(() => undefined);
    if (!(await this.responds())) throw this.#hangs();
    // A page that clears its storage and reloads must not get the old one back.
    await this.#install({});
  }

  async resize(width: number, height: number): Promise<void> {
    if (width === this.#width && height === this.#height && this.#stamp !== undefined) return;
    this.#width = width;
    this.#height = height;
    await this.#captured;
    const metrics = { width, height, deviceScaleFactor: 0, mobile: false };
    await this.#session.call("Emulation.setDeviceMetricsOverride", metrics);
  }

  async appearance(value: "dark" | "light"): Promise<void> {
    await this.#session.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  }

  /** Lets a document scale itself; false for a page, which its viewer scales as a whole. */
  zoom(steps: number): boolean {
    if (!this.#server.reader) return false;
    const event = `dispatchEvent(new CustomEvent("pi:zoom", { detail: ${Math.trunc(steps)} }))`;
    void this.#session.evaluate(event).catch(() => undefined);
    return true;
  }

  /** Sends every new picture of the page to `frame`, beginning with one at once. */
  show(size: FrameSize, frame: ShowFrame): Promise<void> {
    this.#gestures.shown();
    this.#monitor();
    return this.#screencast.start(size, frame);
  }

  /** Stops the pictures and saves the page's storage; the page itself stays as it is. */
  async hide(): Promise<void> {
    clearTimeout(this.#check);
    this.#leaving = undefined;
    if (!this.#session.open) return;
    await Promise.allSettled([
      this.#screencast.stop(),
      this.#stamp === undefined ? undefined : this.#storage.save(this.#session),
    ]);
  }

  /** Waits until a document is drawn, or asks for its password. The user sees the page meanwhile. */
  async drawn(): Promise<void> {
    if (this.reader) await this.#session.evaluate("globalThis.documentReady", READER_MS).catch(() => undefined);
  }

  /** A picture of the view with one pixel per CSS pixel, without the empty space below a short page. */
  picture(): Promise<string> {
    const picture = this.#capture();
    this.#captured = picture.catch(() => undefined);
    return picture;
  }

  async describe(): Promise<PageDescription> {
    const { text: shown, ...size } =
      await this.#session.inspect<Omit<PageDescription, "width" | "height">>(DESCRIPTION);
    const written = this.reader ? await this.#session.evaluate<unknown>("globalThis.documentText?.()") : undefined;
    const text = typeof written === "string" ? written.slice(0, MAX_DOCUMENT_TEXT) : shown;
    return { width: this.#width, height: this.#height, ...size, text: plainText(text) };
  }

  async answer(accept: boolean): Promise<void> {
    const leaving = this.#leaving;
    const asked = this.#question !== undefined;
    this.#leaving = undefined;
    this.#question = undefined;
    if (asked || leaving) this.#options.events.question();
    if (asked) {
      const answered = this.#session.callNow("Page.handleJavaScriptDialog", { accept });
      this.#session.resume();
      await answered;
    } else if (leaving && accept) this.#options.events.open(leaving.address);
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
    await this.settle().catch(() => undefined);
    await this.hide();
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
      session.call("Emulation.setFocusEmulationEnabled", { enabled: true }),
      session.call("Page.setInterceptFileChooserDialog", { enabled: true }),
      this.appearance(this.#options.appearance),
    ]);
    const state = this.#storage.read();
    if (Object.keys(state).length) this.#server.inform();
    await this.#install(state);
  }

  #hangs(): Error {
    this.#stuck = true;
    return new Error("The page does not respond.");
  }

  /** A script may get stuck after loading, while nobody is asking for another picture. */
  #monitor(): void {
    clearTimeout(this.#check);
    this.#check = setTimeout(() => {
      void this.responds()
        .then((alive) => {
          if (alive && this.#screencast.running) this.#monitor();
        })
        .catch(() => undefined);
    }, HANG_MS / 2).unref();
  }

  #stop(reason: string): void {
    if (!this.#session.open && this.#closing) return;
    this.#closing = true;
    clearTimeout(this.#check);
    this.#screencast.drop();
    this.#leaving = undefined;
    this.#question = undefined;
    this.#session.end(reason);
    this.#unlisten();
    void this.#session.closeWindow();
    this.#options.events.notice(reason);
  }

  async #capture(): Promise<string> {
    const end = await this.#session.inspect<number>(EXTENT).catch(() => 0);
    const shot = {
      format: "png",
      captureBeyondViewport: false,
      // Always the whole view: capturing a part would leave the pictures that show() sends stretched to that part.
      clip: { x: 0, y: 0, width: this.#width, height: this.#height, scale: 1 / this.#options.scale },
    };
    const { data } = await this.#session.ask<{ data: string }>("Page.captureScreenshot", shot, PICTURE_MS);
    // Chrome drops the frames it was making meanwhile, so what is on screen starts over from the page as it is now.
    await this.#screencast.restart();
    return end > 0 ? topOfPng(data, Math.max(MIN_PICTURE, Math.ceil(end))) : data;
  }

  /** The script every document of the page starts with; `state` fills an empty localStorage. */
  async #install(state: Readonly<Record<string, string>>): Promise<void> {
    if (this.#script !== undefined)
      await this.#session.call("Page.removeScriptToEvaluateOnNewDocument", { identifier: this.#script });
    const source = pageScript(state);
    const { identifier } = await this.#session.call<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", {
      source,
    });
    this.#script = identifier;
  }

  async #request(paused: PausedRequest): Promise<void> {
    const { method, ...answer } = await this.#server.answer(paused, this.#session.target);
    await this.#session.call(method, { requestId: paused.requestId, ...answer });
  }

  /**
   * An address outside the page. It can carry whatever the page read, so it opens at once only for a press on a link that
   * leads there, and that link must stand in the page's file if the page had anything else to read. Any other is asked
   * about. A reader is our own code and opens only what the document links.
   */
  async #leave(address: string): Promise<void> {
    const url = URL.parse(address)?.href;
    const pressed = this.#gestures.target;
    if (!url || !/^(?:https?|mailto):/.test(url) || !this.#gestures.recent) return;
    const objection = this.#gestures.spend("open");
    if (objection) {
      this.#problems.add(objection);
      return;
    }
    const { link, written } = await pressed;
    if (this.#server.trusted || (link === url && !this.#server.invented(written))) {
      this.#options.events.open(url);
      return;
    }
    if (!this.#screencast.running) return; // Nobody sees the page, or would see the question.
    this.#leaving = { address: url, since: performance.now() };
    this.#options.events.question();
  }

  #dialog(type: string, message: string): void {
    if (type === "confirm" && this.#gestures.recent) {
      this.#leaving = undefined;
      this.#question = oneLine(message);
      this.#session.wait();
      this.#options.events.question();
      return;
    }
    if (type === "alert") this.#options.events.notice(oneLine(message));
    if (type === "prompt") this.#problems.add("prompt() cannot be answered here: ask with a field in the page.");
    if (type === "confirm") this.#problems.add("confirm() is answered with no unless a click or key came before it.");
    const accept = type === "alert" || type === "beforeunload";
    void this.#session.call("Page.handleJavaScriptDialog", { accept }).catch(() => undefined);
  }

  #report(payload: unknown): void {
    const report = pageReport(payload);
    if (!report) return;
    const { type, value } = report;
    const { events } = this.#options;
    if (type === "open") void this.#leave(value).catch(() => undefined);
    else if (type === "send") void this.#send(plainText(value).trim()).catch(() => undefined);
    else if (type === "copy") {
      if (this.#gestures.recent) events.copy(value);
    } else {
      const at = /^(-?\d+),(-?\d+)$/.exec(value);
      this.#caret = at ? { x: Number(at[1]), y: Number(at[2]) } : undefined;
      this.controls.field = value !== "";
      events.caret();
    }
  }

  async #send(message: string): Promise<void> {
    if (!message || !(await this.grants("send"))) return;
    const { events } = this.#options;
    if (message.length > MAX_SENT)
      events.notice(`The page tried to send ${message.length} characters; at most ${MAX_SENT} fit in a message.`);
    else events.send(message);
  }
}
