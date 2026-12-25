import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getPackageDir } from "@earendil-works/pi-coding-agent";
import { RexClient } from "../kit/rex/client.ts";
import type { Beside } from "../kit/rex/layout.ts";
import { SideStrip } from "../kit/rex/strip.ts";
import { MIN_CHAT_COLUMNS, MIN_PANEL_COLUMNS } from "../viewer/display.ts";
import { exec } from "./exec.ts";
import type { Driver } from "./place.ts";

export interface Program {
  focus(where: "chat" | "viewer"): Promise<unknown>;
  /**
   * Takes the pane out of sight, where a terminal can do that. `tell` lets the viewer know, at the moment that suits what
   * the terminal does with the output of a pane nobody sees.
   */
  hide?(tell: () => void): Promise<unknown>;
  /** Puts it back where the user left it. With `keyboard` it gets the keyboard, if it had it then. */
  show?(tell: () => void, keyboard: boolean): Promise<unknown>;
  close(): Promise<unknown>;
}

export interface Launch {
  readonly driver: Driver | "window" | "hidden";
  readonly focus: boolean;
}

/** How the user left the pane: its place beside the chat, how wide the two were together, and whether it had the keyboard. */
interface Left {
  readonly place: Beside | undefined;
  readonly room: number;
  readonly keyboard: boolean;
}

const COMMAND_MS = 3000;
/** Rex tells the chat of its new size some time after a move. Until then the window counts as it was. */
const SETTLE_MS = 1000;

const columnsNow = (): number => process.stdout.columns ?? 80;
const narrow = (room: number): boolean => room < MIN_CHAT_COLUMNS + MIN_PANEL_COLUMNS;
const sideways = ({ side }: Beside): boolean => side === "right" || side === "left";
const usualPlace = (room: number, border = 0): Beside =>
  narrow(room)
    ? { side: "below", share: 0.5 }
    : { side: "right", share: Math.min(0.5, 1 - (MIN_CHAT_COLUMNS + border) / room) };
/** Where the user left it, as long as the window has not turned from a wide one into a narrow one or back. */
const lastPlace = ({ place, room: before }: Left, room: number): Beside | undefined =>
  narrow(before) === narrow(room) ? place : undefined;

export async function launch({ driver, focus }: Launch, socket: string): Promise<Program> {
  const node = "bun" in process.versions ? "node" : process.execPath;
  const command = [
    node,
    "--disable-warning=ExperimentalWarning",
    fileURLToPath(new URL("./main.mjs", import.meta.url)),
    socket,
    getPackageDir(),
    driver,
    // Who has the keyboard: a terminal reports only changes.
    focus ? "viewer" : "chat",
  ];
  if (driver === "window" || driver === "hidden") {
    const child = spawn(node, command.slice(1), { stdio: "ignore" });
    await new Promise<void>((resolve, reject) => child.once("error", reject).once("spawn", resolve));
    return { focus: async () => undefined, close: async () => child.kill("SIGKILL") };
  }
  let left: Left = { place: undefined, room: columnsNow(), keyboard: false };
  if (driver === "Rex") {
    const rex = RexClient.fromEnvironment(exec);
    if (!rex) throw new Error("Not in a Rex pane.");
    const strip = new SideStrip(rex);
    const block = await strip.open({ label: "Viewer", command, focus }, usualPlace(left.room));
    let moved = performance.now();
    return {
      async hide(tell) {
        const chat = columnsNow();
        const { place, focused } = await strip.detach(block);
        tell();
        left = { place, room: place && sideways(place) ? chat / (1 - place.share) : chat, keyboard: focused };
        moved = performance.now();
      },
      async show(tell, keyboard) {
        // Rex keeps what a detached pane draws, so it comes back with its picture, however busy the chat is by then.
        tell();
        const room = performance.now() - moved < SETTLE_MS ? left.room : columnsNow();
        await strip.open(block, lastPlace(left, room) ?? usualPlace(room));
        moved = performance.now();
        if (keyboard && left.keyboard) await rex.focus(block);
      },
      focus: (where) => (where === "chat" ? rex.run(["block", "focus", rex.block]) : rex.focus(block)),
      close: () => strip.close(block),
    };
  }

  const run = async (program: string, ...args: string[]): Promise<string> => {
    const { stdout, code, killed } = await exec(program, args, { timeout: COMMAND_MS });
    if (killed || code !== 0) throw new Error(driver + " did not accept the split.");
    return stdout.trim();
  };
  const { TMUX_PANE, WEZTERM_PANE, KITTY_WINDOW_ID } = process.env;
  const keep = focus ? [] : ["--keep-focus"];
  const below = narrow(columnsNow());
  const id = (value: string, from: string | undefined): string => {
    if (!/^\d+$/.test(value) || value === from) throw new Error(driver + " returned no pane.");
    return value;
  };
  if (driver === "WezTerm") {
    const wez = (...args: string[]) => run("wezterm", "cli", ...args);
    const pane = id(
      await wez("split-pane", below ? "--bottom" : "--right", "--pane-id", WEZTERM_PANE!, "--", ...command),
      WEZTERM_PANE,
    );
    const activate = (target: string) => wez("activate-pane", "--pane-id", target);
    if (!focus) await activate(WEZTERM_PANE!);
    return {
      focus: (where) => activate(where === "chat" ? WEZTERM_PANE! : pane),
      close: () => wez("kill-pane", "--pane-id", pane),
    };
  }
  if (driver === "Kitty") {
    const kitty = (...args: string[]) => run("kitty", "@", ...args);
    const pane = id(
      await kitty(
        "launch",
        below ? "--location=hsplit" : "--location=vsplit",
        "--match",
        "id:" + KITTY_WINDOW_ID,
        ...keep,
        "--",
        ...command,
      ),
      KITTY_WINDOW_ID,
    );
    const target = ["--match", "id:" + pane];
    return {
      focus: (where) => kitty("focus-window", "--match", "id:" + (where === "chat" ? KITTY_WINDOW_ID : pane)),
      close: () => kitty("close-window", ...target),
    };
  }
  const tmux = (...args: string[]) => run("tmux", ...args);
  const chat = TMUX_PANE!;
  const split = async (last: Left): Promise<string[]> => {
    const [columns, rows, pass] = (
      await tmux("display-message", "-p", "-t", chat, "#{pane_width} #{pane_height} #{allow-passthrough}")
    ).split(" ");
    if (pass !== "on" && pass !== "all") throw new Error("tmux graphics passthrough is off.");
    const width = Number(columns);
    const place = lastPlace(last, width) ?? usualPlace(width, 1);
    // A share that came from whole cells gives the same cells again.
    const cells = Math.floor(place.share * (sideways(place) ? width : Number(rows)) + 1e-6);
    const before = place.side === "left" || place.side === "above" ? ["-b"] : [];
    return [sideways(place) ? "-h" : "-v", ...before, "-l", String(cells)];
  };
  const pane = await tmux(
    "split-window",
    ...(await split(left)),
    "-P",
    "-F",
    "#{pane_id}",
    "-t",
    chat,
    ...(focus ? [] : ["-d"]),
    "--",
    ...command,
  );
  if (!/^%\d+$/.test(pane) || pane === chat) throw new Error("tmux returned no pane.");
  return {
    async hide(tell) {
      // A pane that fills the window says nothing about its place.
      const unzoom = ["if-shell", "-F", "-t", pane, "#{window_zoomed_flag}", "resize-pane -Z -t " + pane, ";"];
      left = tmuxPlace(await tmux(...unzoom, "list-panes", "-a", "-F", TMUX_FORMAT), pane, chat);
      await tmux("break-pane", "-d", "-n", "Viewer", "-s", pane);
      tell();
    },
    async show(tell, keyboard) {
      const focused = keyboard && left.keyboard ? [] : ["-d"];
      await tmux("join-pane", ...(await split(left)), ...focused, "-s", pane, "-t", chat);
      // tmux drops the pictures of a pane out of sight, so the viewer draws only now.
      tell();
    },
    focus: (where) => tmux("select-pane", "-t", where === "chat" ? chat : pane),
    close: () => tmux("kill-pane", "-t", pane),
  };
}

const TMUX_FORMAT =
  "#{pane_id} #{window_id} #{pane_left} #{pane_top} #{pane_width} #{pane_height} #{pane_active}#{window_active}";

/** tmux knows no sides, only where in its window each pane begins and how many cells it has. */
function tmuxPlace(list: string, viewer: string, chat: string): Left {
  const panes = new Map(
    list.split("\n").map((line) => {
      const [id = "", window, ...cells] = line.split(" ");
      const [x = 0, y = 0, width = 0, height = 0] = cells.map(Number);
      return [id, { window, x, y, width, height, active: cells[4] === "11" }] as const;
    }),
  );
  const [its, pi] = [panes.get(viewer), panes.get(chat)];
  if (!its || !pi) throw new Error("tmux does not know the pane any more.");
  const keyboard = its.active;
  if (its.window !== pi.window) return { place: undefined, room: pi.width, keyboard };
  const beside = its.x >= pi.x + pi.width ? "right" : its.x + its.width <= pi.x ? "left" : undefined;
  if (beside) {
    const room = pi.width + 1 + its.width;
    return { place: { side: beside, share: its.width / room }, room, keyboard };
  }
  const room = pi.height + 1 + its.height;
  return { place: { side: its.y > pi.y ? "below" : "above", share: its.height / room }, room: pi.width, keyboard };
}
