import type { Theme } from "@earendil-works/pi-coding-agent";
import { isKeyRepeat, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Line } from "../kit/layout/line.ts";
import { plainLine, plural } from "../kit/text.ts";

interface Actions {
  readonly side?: string;
  reply(): void;
  aside(): void;
  copy(): void;
  clear(): void;
  /** Ends the choosing. A finger has no Escape. */
  done(): void;
}

interface Action {
  readonly label: string;
  run(): void;
}

interface Choice {
  readonly count: number;
  /** What is counted. */
  readonly unit: string;
  /** What a click or key is about now, or what one can do. */
  readonly name: string;
}

/** The same actions, keys and click targets in the chat and under a picture. */
export class BlockBar {
  readonly #actions: readonly Action[];
  readonly #clear: Action;
  readonly #done: Action;
  #button = -1;
  #isEmpty = true;

  constructor(actions: Actions) {
    this.#actions = [
      { label: "Reply", run: actions.reply },
      { label: actions.side ?? "Ask aside", run: actions.aside },
      { label: "Copy", run: actions.copy },
    ];
    this.#clear = { label: "Clear", run: actions.clear };
    this.#done = { label: "Done", run: actions.done };
  }

  get #buttons(): readonly Action[] {
    return [...this.#actions, this.#isEmpty ? this.#done : this.#clear];
  }

  blur(): void {
    this.#button = -1;
  }

  key(data: string): boolean {
    const buttons = this.#buttons;
    const tab = Number(matchesKey(data, "tab")) - Number(matchesKey(data, "shift+tab"));
    if (tab) {
      const count = buttons.length;
      this.#button = (Math.max(this.#button, tab < 0 ? 0 : -1) + tab + count) % count;
      return true;
    }
    const action = matchesKey(data, "ctrl+c")
      ? buttons[2]
      : matchesKey(data, "enter")
        ? buttons[Math.max(0, this.#button)]
        : matchesKey(data, "space")
          ? buttons[this.#button]
          : undefined;
    if (!action) return false;
    if (!isKeyRepeat(data)) action.run();
    return true;
  }

  draw(width: number, theme: Pick<Theme, "fg" | "bold" | "inverse">, { count, name, unit }: Choice): Line {
    this.#isEmpty = !count;
    const buttons = this.#buttons;
    const gap = width >= 45 ? " │ " : " ";
    const room = width - buttons.reduce((sum, { label }) => sum + visibleWidth(gap + label), 0);
    const counted = count ? plural(count, unit) : "";
    const about = [counted, plainLine(name)].filter(Boolean).join(" · ");
    // The number alone where there is no room for more, and nothing instead of a zero.
    const short = room >= visibleWidth(counted) ? counted : String(count);
    const title = room > visibleWidth(counted) + 6 ? about : short;
    const line = new Line(theme.bold(truncateToWidth(title, Math.max(1, room), "…")));
    buttons.forEach(({ label, run }, index) => {
      line.add(theme.fg("dim", gap));
      line.add(this.#button === index ? theme.inverse(label) : theme.fg("accent", label), run);
    });
    return line;
  }
}
