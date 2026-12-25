import * as tui from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";

export class SplitUnavailable extends Error {}

export type Driver = "Rex" | "tmux" | "WezTerm" | "Kitty";
/** The others can only close a pane. */
export const canHide = (driver: string): boolean => driver === "Rex" || driver === "tmux";
export type Place =
  | { readonly place: "pane"; readonly driver: Driver; readonly reason: string }
  | { readonly place: "dock" | "window"; readonly reason: string };

interface Facts {
  readonly wanted: "auto" | "pane" | "dock" | "window";
  readonly placeholders: boolean;
  readonly images: boolean;
  readonly fullscreen: boolean;
  readonly tmuxGraphics: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly failed?: string | undefined;
}

/** An inherited variable alone does not mean that this is still the terminal it names. */
function split({ env, tmuxGraphics, placeholders }: Facts): Driver | undefined {
  if (env.TMUX) return tmuxGraphics && /^%\d+$/.test(env.TMUX_PANE ?? "") ? "tmux" : undefined;
  if (!placeholders) return undefined;
  const program = env.TERM_PROGRAM?.toLowerCase();
  if (program === "rex" && env.REX_BLOCK?.startsWith("block:")) return "Rex";
  if (program === "wezterm" && /^\d+$/.test(env.WEZTERM_PANE ?? "")) return "WezTerm";
  if (env.KITTY_LISTEN_ON && /^\d+$/.test(env.KITTY_WINDOW_ID ?? "")) return "Kitty";
  return undefined;
}

export function choosePlace(facts: Facts): Place {
  const { wanted, images, placeholders, fullscreen, failed } = facts;
  if (wanted === "window") return { place: "window", reason: "viewer.place is window" };
  if (!images) return { place: "window", reason: "Pi Show images is off; no automatic opening" };
  const driver = !failed && wanted !== "dock" && split(facts);
  if (driver) return { place: "pane", driver, reason: driver + " split with Kitty graphics" };
  const reason = failed ?? (wanted === "dock" ? "viewer.place is dock" : "no graphics-capable split");
  if (fullscreen && placeholders) return { place: "dock", reason: reason + "; Pi is fullscreen" };
  return {
    place: "window",
    reason: reason + (placeholders ? "; Pi is not fullscreen" : "; terminal lacks Kitty placeholders"),
  };
}

export function placeFor({ settings, surface }: SessionScope, failed?: string): Place {
  const env = process.env;
  const kitty =
    tui.getCapabilities().images === "kitty" ||
    !!env.KITTY_WINDOW_ID ||
    !!env.GHOSTTY_RESOURCES_DIR ||
    !!env.REX_BLOCK?.startsWith("block:") ||
    settings.get("render.placeholders") === "on";
  return choosePlace({
    wanted: settings.get("viewer.place"),
    env,
    failed,
    images: surface.showImages,
    fullscreen: surface.fullscreen,
    placeholders: surface.placeholders,
    tmuxGraphics: kitty && settings.get("render.placeholders") !== "off",
  });
}
