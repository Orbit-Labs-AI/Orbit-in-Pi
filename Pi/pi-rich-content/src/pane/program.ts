import { createConnection } from "node:net";
import type { PassagePlace } from "../browser/page-replies.ts";
import type { WaitingReply } from "../replies/reply.ts";
import { desktopAvailable } from "../terminal/terminal.ts";
import { Browsers } from "../viewer/browsers.ts";
import type { ChatLink } from "../viewer/chat-link.ts";
import type { View } from "../viewer/display.ts";
import type { MediaItem } from "../viewer/media.ts";
import {
  receive,
  send,
  toViewer,
  type Screen,
  type Position,
  type Preferences,
  type RunningDisplay,
  type ToChat,
  type ToViewer,
} from "./protocol.ts";

/** The browser and its pages stay here whether a pane or Pi displays them. */
export function run(path: string, driver: string): void {
  const socket = createConnection(path);
  const tell = (message: ToChat) => send(socket, message);
  const chat: ChatLink = {
    send: (text, title) => tell({ type: "send", text, title }),
    copy: (text) => tell({ type: "copy", text }),
    moved: (file, spot) => tell({ type: "spot", file, spot }),
    notice: (text) => tell({ type: "notice", text }),
    quote: (quote, aside) => tell({ type: "quote", quote, aside }),
    writing: (page, quote) => tell({ type: "writing", page, ...(quote ? { quote } : {}) }),
    toggle: () => tell({ type: "toggle" }),
    move: () => tell({ type: "move" }),
  };
  let screen: RunningDisplay | undefined;
  let surface: Screen | undefined;
  let browsers: Browsers | undefined;
  let config: Preferences | undefined;
  let marks: readonly WaitingReply[] = [];
  let ending = false;
  let position: Position = { count: 1, index: 0 };
  const end = async (code = 0, dismissed = false) => {
    if (ending) return;
    ending = true;
    // Pi takes the dock down now, and not when the browser has ended: until then it would swallow what the user types.
    if (dismissed) tell({ type: "closed" });
    const watchdog = setTimeout(() => process.exit(1), 1_800);
    try {
      await (screen ? screen.display.dispose() : browsers?.dispose());
      screen?.stop();
      socket.end();
    } finally {
      clearTimeout(watchdog);
      process.exitCode = code;
    }
  };
  const close = () => void end();
  process.once("SIGHUP", close);
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
  socket.on("error", close);
  socket.on("close", close);
  const view = <T extends MediaItem>(start: T, passage?: PassagePlace, spot?: unknown): View<T> => ({
    start,
    passage,
    spot,
    count: () => position.count,
    index: () => position.index,
    select: (index) => {
      // Several presses can arrive before the chat has returned even the first picture.
      position = { count: position.count, index: index < 0 ? position.count + index : index };
      tell({ type: "select", index: position.index });
    },
  });
  const window = driver === "window" || driver === "hidden";
  const visible = driver === "window" && desktopAvailable();
  let mounting: Promise<void> | undefined;
  async function mount(first: Preferences, pages: Browsers, message: ToViewer): Promise<void> {
    const page = message.type === "present" || message.type === "show" ? message.item : undefined;
    if (page?.kind === "page") await pages.for(page.generated).warm();
    if (message.type === "warm") await pages.for(message.generated).warm();
    if (ending) return;
    const { start } = await (window ? import("./window.ts") : import("./terminal.ts"));
    if (ending) return;
    screen = start(driver, config ?? first, chat, () => void end(0, true), pages, tell, surface, close);
    screen.display.mark(marks);
  }
  async function take(message: ToViewer): Promise<void> {
    if (ending) return;
    if (message.type === "quit") return close();
    if (message.type === "ping") return tell({ type: "pong" });
    if (message.type === "screen") {
      surface = { ...message.screen };
      screen?.control?.(message);
      if (message.wait) tell({ type: "mounted" });
      return;
    }
    if (message.type === "resize" || message.type === "focus") {
      if (!screen && surface) {
        if (message.type === "resize") Object.assign(surface, { columns: message.columns, rows: message.rows });
        else surface.focused = message.focused;
      }
      screen?.control?.(message);
      return;
    }
    if (message.type === "configure") {
      config = message.preferences;
      screen?.update(config);
      return;
    }
    if (message.type === "marks") {
      marks = message.quotes;
      screen?.display.mark(marks);
      return;
    }
    if (message.type === "input" || message.type === "mouse" || message.type === "cleared") {
      if (mounting) await mounting;
      return screen?.control?.(message);
    }
    if (!config) return close();
    if (!mounting) {
      const initial = config;
      browsers = new Browsers(
        config.agentDir,
        {
          executable: () => config?.browser || undefined,
          online: () => config?.online === true,
          scale: () => (window ? 1 : initial.scale),
          appearance: () => config?.appearance ?? initial.appearance,
        },
        visible,
      );
      mounting = mount(initial, browsers, message);
      if (message.type === "warm") return mounting;
    }
    await mounting;
    if (!screen || ending) return;
    const { display } = screen;
    switch (message.type) {
      case "visibility":
        await display.setVisible(message.shown, true, message.temporary);
        if (!message.shown) screen.stop();
        if (message.wait) tell({ type: "mounted" });
        break;
      case "notice":
        display.notice(message.text);
        break;
      case "warm":
        display.warm(message.generated);
        break;
      case "position":
        position = message;
        screen.redraw();
        break;
      case "show":
        position = message;
        await display.show(view(message.item, message.passage, message.spot), true);
        break;
      case "present":
        position = message;
        void display
          .present(view(message.item), message.picture)
          .then((report) => tell({ type: "report", report, id: message.id }))
          .catch(() => end(1));
        break;
    }
  }
  receive(socket, toViewer, (message) => void take(message).catch(() => end(1)));
  tell({ type: "ready" });
}
