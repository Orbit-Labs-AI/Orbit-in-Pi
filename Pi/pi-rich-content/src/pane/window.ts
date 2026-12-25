import { createHash } from "node:crypto";
import { basename } from "node:path";
import { inspectPage } from "../artifacts/inspect.ts";
import type { ArtifactReport } from "../artifacts/report.ts";
import { openAddress } from "../files/open.ts";
import { TemporaryFiles } from "../files/temporary.ts";
import { PageQuotes } from "../replies/page-quotes.ts";
import { remoteTerminal } from "../terminal/terminal.ts";
import type { Browsers } from "../viewer/browsers.ts";
import type { ChatLink } from "../viewer/chat-link.ts";
import type { Display, View } from "../viewer/display.ts";
import { followFile } from "../viewer/follow-file.ts";
import type { MediaItem, PageItem } from "../viewer/media.ts";
import { exec } from "./exec.ts";
import type { Preferences, RunningDisplay } from "./protocol.ts";

async function fileFor(
  item: Exclude<MediaItem, { kind: "picture" }>,
  files: TemporaryFiles,
  cwd: string,
): Promise<string> {
  switch (item.kind) {
    case "page":
      return item.path;
    case "diagram":
      return files.write("diagram.md", "\x60\x60\x60mermaid\n" + item.source + "\n\x60\x60\x60");
    case "card":
      throw new Error(item.detail);
    case "link": {
      const { loadPicture } = await import("../pictures/visuals.ts");
      const data = await loadPicture(item.href, {
        cwd,
        signal: AbortSignal.timeout(10_000),
        allow: async () => false,
      });
      if (!data) throw new Error("The picture is outside the working directory.");
      return files.write("picture.html", '<img style="max-width:100%" src="' + data + '">');
    }
  }
}

/** No port, file: navigation or scripts in the user's browser. The very same private page is visible to the user. */
export function start(
  driver: string,
  preferences: Preferences,
  chat: ChatLink,
  close: () => void,
  browsers: Browsers,
): RunningDisplay {
  const visible = browsers.window;
  const files = new TemporaryFiles();
  const open = new Map<string, { title: string; unwatch?: (() => void) | undefined; picture?: string | undefined }>();
  const pictures = new Map<string, Promise<string>>();
  let lastNotice = -Infinity;
  const keyOf = (file: string, generated: boolean): string => (generated ? "html:" : "file:") + file;
  const titleOf = (file: string, generated: boolean): string =>
    open.get(keyOf(file, generated))?.title ?? basename(file);
  const quotes = new PageQuotes({
    quote: (quote, aside) => chat.quote(quote, aside),
    // The keys are the browser's own here.
    bar: () => ({ shown: preferences.bar, reply: "", aside: "" }),
    marked: () => browsers.refreshMarks(),
  });
  browsers.attach({
    saved: (_file, path) =>
      chat.notice(path ? "Saved to " + path : "Could not save the file. Check folder permissions and disk space."),
    events: (file, generated) => ({
      ...quotes.events(file, () => titleOf(file, generated)),
      send: (text) => chat.send(text, titleOf(file, generated)),
      copy: (text) =>
        void import("@earendil-works/pi-coding-agent")
          .then((sdk) => sdk.copyToClipboard(text))
          .catch(() => chat.notice("The clipboard is unavailable.")),
      open: (address) =>
        void openAddress(exec, address).then((opened) =>
          chat.notice(opened ? "Opened " + address : "Could not open " + address + " in your browser."),
        ),
      notice: (text) => {
        const now = performance.now();
        if (!visible || now - lastNotice < 1500) return;
        lastNotice = now;
        chat.notice(text);
      },
      question: () => undefined,
      caret: () => undefined,
      closed() {
        const key = keyOf(file, generated);
        const page = open.get(key);
        page?.unwatch?.();
        if (page?.picture) pictures.delete(page.picture);
        open.delete(key);
        browser(generated).use(file, false);
        if (!open.size) close();
      },
    }),
  });
  const browser = (generated: boolean) => browsers.for(generated);
  async function show(
    file: string,
    title: string,
    generated: boolean,
    picture?: boolean,
    source?: string,
  ): Promise<ArtifactReport> {
    const pages = browser(generated);
    const key = keyOf(file, generated);
    const prior = open.get(key);
    const opening = pages.page(file);
    if (prior && picture === undefined) await (await opening).controls.bringToFront();
    if (visible) {
      pages.use(file, true);
      prior?.unwatch?.();
      const unwatch = followFile(file, () => {
        void opening
          .then((page) => page.refresh())
          .catch(() => chat.notice("Could not reload the file. Reopen it from Pi."));
      });
      open.set(key, { title, unwatch, picture: source ?? prior?.picture });
    }
    const place = (): ArtifactReport["place"] =>
      visible
        ? "window"
        : driver === "hidden"
          ? "waiting"
          : {
              unavailable: remoteTerminal()
                ? "a window on the remote host would not be visible over SSH."
                : "this host has no graphical display.",
            };
    const report = await inspectPage(
      opening,
      !!picture,
      async (page) => {
        if (!visible) await page.resize(1200, 800);
        await page.refresh();
      },
      place,
    );
    if (typeof report.place === "object") chat.notice("Viewer: " + report.place.unavailable);
    return report;
  }
  const display: Display = {
    get state() {
      return open.size > 0 ? "shown" : "closed";
    },
    warm(generated) {
      void browser(generated).warm();
    },
    async show({ passage, start }) {
      const generated = start.kind === "page" && !!start.generated;
      let path: Promise<string>;
      let source: string | undefined;
      if (start.kind === "picture" && start.data === undefined) path = Promise.resolve(start.file);
      else if (start.kind === "picture") {
        source = createHash("sha256").update(start.mimeType).update(start.data).digest("hex");
        path =
          pictures.get(source) ??
          files.write("picture." + start.mimeType.split("/")[1], Buffer.from(start.data, "base64"));
        pictures.set(source, path);
      } else path = fileFor(start, files, preferences.cwd);
      await path
        .then((file) => {
          const shown = show(file, start.title, generated, undefined, source);
          if (passage) browsers.reveal({ path: file, generated }, passage);
          return shown;
        })
        .catch((error) => {
          if (source && pictures.get(source) === path) pictures.delete(source);
          chat.notice(String(error));
        });
    },
    present({ start }: View<PageItem>, picture) {
      return show(start.path, start.title, !!start.generated, picture);
    },
    notice: chat.notice,
    mark: (waiting) => quotes.mark(waiting),
    reconcile: () => undefined,
    setVisible: close,
    async dispose() {
      for (const page of open.values()) page.unwatch?.();
      open.clear();
      pictures.clear();
      await Promise.allSettled([browsers.dispose(), files.dispose()]);
    },
  };
  return {
    display,
    update(next) {
      preferences = next;
      browsers.refreshAppearance();
      browsers.refreshMarks();
    },
    redraw: () => undefined,
    stop: () => undefined,
  };
}
