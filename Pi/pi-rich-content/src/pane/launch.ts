import { mkdir } from "node:fs/promises";
import { delimiter, dirname } from "node:path";
import { IDENTITY } from "../identity.ts";
import { dataDirectory } from "../kit/package.ts";
import { RexClient } from "../kit/rex/client.ts";
import { presentBlocks, sideOf, type Beside } from "../kit/rex/layout.ts";
import { SideStrip } from "../kit/rex/strip.ts";
import { fitsBeside, MIN_CHAT_COLUMNS } from "../viewer/display.ts";
import type { Stand } from "../viewer/saved-view.ts";
import { exec, PANE_PROGRAM } from "./exec.ts";
import { ChatZoomed, type Driver } from "./place.ts";

export interface Pane {
  focus(where: "chat" | "viewer"): Promise<unknown>;
  readonly stand: Stand;
  position?(unzoom: boolean): Promise<Left>;
  close(): Promise<unknown>;
}

export interface Launch {
  readonly driver: Driver;
  readonly focus: boolean;
  readonly automatic?: boolean;
  readonly agentDir: string;
  readonly room?: number;
  readonly stand?: Stand | undefined;
}

/** How the user left the pane: its place beside the chat, how wide the two were together, and whether it had the keyboard. */
interface Left {
  readonly place: Beside | undefined;
  readonly room: number;
  readonly keyboard: boolean;
}

const COMMAND_MS = 3000;
const columnsNow = (): number => process.stdout.columns ?? 80;
const sideways = ({ side }: Pick<Stand, "side">): boolean => side === "right" || side === "left";

/** Where the user left the pane. A width that nobody gave a pane yet leaves the chat its columns, as the dock does. */
function placeIn(room: number, border: number, { place, share, side = "right" }: Partial<Stand> = {}): Beside {
  const beside = sideways({ side });
  if (beside && !fitsBeside(room)) return { side: "below", share: 0.5 };
  const given = place === "pane" && share !== undefined;
  return {
    side,
    share: beside && !given ? Math.min(share ?? 0.5, 1 - (MIN_CHAT_COLUMNS + border) / room) : (share ?? 0.5),
  };
}

export async function split(
  { driver, focus, automatic, agentDir, stand, room = columnsNow() }: Launch,
  command: readonly [string, ...string[]],
): Promise<Pane> {
  const placeFor = (room: number) => placeIn(room, driver === "tmux" ? 1 : 0, stand);
  if (driver === "Rex") {
    const rex = RexClient.fromEnvironment(exec);
    if (!rex) throw new Error("Not in a Rex pane.");
    const view = await rex.view();
    // A pane that was closed keeps no place, so one that is still there was left by a restart: see app/reopening.ts. The
    // chat may have been zoomed over it.
    const old = stand?.block && presentBlocks(view).has(stand.block);
    if (!old && view.windows.some((window) => window.zoomed_block_id === rex.block)) {
      if (automatic) throw new ChatZoomed("Pi is zoomed in Rex");
      await rex.run(["zoom", rex.block, "--off"]);
    }
    const strip = new SideStrip(rex);
    const cwd = dataDirectory(agentDir, IDENTITY);
    await mkdir(cwd, { recursive: true });
    const env = { PATH: [process.env.PATH, dirname(command[0])].filter(Boolean).join(delimiter) };
    const place = placeFor(room);
    const program = { label: "Viewer", role: "viewer", command, focus, cwd, env } as const;
    const block = old ? await strip.replace(stand.block, program, PANE_PROGRAM) : await strip.open(program, place);
    return {
      stand: { place: "pane", ...place, block },
      async position() {
        const view = await rex.view();
        const current = sideOf(view, block, rex.block);
        const keyboard = view.windows.some((window) => window.focused_block_id === block);
        const chat = columnsNow();
        return { place: current, keyboard, room: current && sideways(current) ? chat / (1 - current.share) : chat };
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
  let place = placeFor(room);
  const below = !sideways(place);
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
      stand: { place: "pane", ...place },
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
      stand: { place: "pane", ...place },
      focus: (where) => kitty("focus-window", "--match", "id:" + (where === "chat" ? KITTY_WINDOW_ID : pane)),
      close: () => kitty("close-window", ...target),
    };
  }
  const tmux = (...args: string[]) => run("tmux", ...args);
  const chat = TMUX_PANE!;
  const dimensions = async (): Promise<string[]> => {
    const [columns, rows, pass] = (
      await tmux("display-message", "-p", "-t", chat, "#{pane_width} #{pane_height} #{allow-passthrough}")
    ).split(" ");
    if (pass !== "on" && pass !== "all") throw new Error("tmux graphics passthrough is off.");
    const width = Number(columns);
    place = placeFor(width);
    // A share that came from whole cells gives the same cells again.
    const cells = Math.floor(place.share * (sideways(place) ? width : Number(rows)) + 1e-6);
    const before = place.side === "left" || place.side === "above" ? ["-b"] : [];
    return [sideways(place) ? "-h" : "-v", ...before, "-l", String(cells)];
  };
  const pane = await tmux(
    "split-window",
    ...(await dimensions()),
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
    stand: { place: "pane", ...place },
    async position(unzoom) {
      const args = unzoom
        ? ["if-shell", "-F", "-t", pane, "#{window_zoomed_flag}", "resize-pane -Z -t " + pane, ";"]
        : [];
      return tmuxPlace(await tmux(...args, "list-panes", "-a", "-F", TMUX_FORMAT), pane, chat);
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
