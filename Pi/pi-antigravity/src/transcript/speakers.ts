import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { AGY, YOU, type Speaker } from "../entries.ts";
import type { MemberState } from "../swarm/status.ts";
import { joined } from "../text/lines.ts";
import { marked, type Part } from "./card.ts";
import type { View } from "./view.ts";

/** Colors for text that say nothing about how something stands, as green, yellow and red do. */
const HUES: readonly ThemeColor[] = ["mdLink", "syntaxString", "syntaxVariable"];

/** Whom the user talks to. Recipients are known by their names alone, and AGY calls its coordinators so. */
const leads = ({ name, role }: Speaker): boolean => [role, name].includes("coordinator") || name === AGY;

/** Whom the user talks to stands out; every other agent keeps the color its name gives it. */
function hueOf(speaker: Speaker): ThemeColor {
  const { name } = speaker;
  if (name === YOU) return "text";
  if (leads(speaker)) return "accent";
  const sum = [...name].reduce((all, char) => (all * 31 + (char.codePointAt(0) ?? 0)) % 9973, 7);
  return HUES[sum % HUES.length] ?? "text";
}

export const nameOf = (speaker: Speaker, view: View): string => view.name(hueOf(speaker), speaker.name);

export function markOf(speaker: Speaker, view: View): string {
  return view.paint(hueOf(speaker), speaker.name === YOU ? "▸" : leads(speaker) ? "◆" : "●");
}

export const handed = ({ from = { name: AGY } }: { from?: Speaker }, view: View, ...what: readonly string[]): Part =>
  marked(markOf(from, view), joined(`${nameOf(from, view)} `, ...what));

/** Each state has a sign of its own, so that no color is needed to tell them apart. */
const STATES: Readonly<Record<MemberState, readonly [sign: string, color: ThemeColor]>> = {
  asking: ["!", "warning"],
  failed: ["✗", "error"],
  working: ["◐", "accent"],
  waiting: ["○", "muted"],
  done: ["✓", "success"],
  stopped: ["■", "muted"],
  ended: ["·", "muted"],
};

const isState = (state: string): state is MemberState => Object.hasOwn(STATES, state);

export function stateColor(state: string): ThemeColor {
  return isState(state) ? STATES[state][1] : "muted";
}

export function stateSign(state: string): string {
  return isState(state) ? STATES[state][0] : "·";
}
