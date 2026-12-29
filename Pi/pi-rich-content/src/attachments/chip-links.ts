import { getCapabilities, hyperlink } from "@earendil-works/pi-tui";
import { clickTarget } from "../files/open.ts";
import { modifierHeld } from "../host/link-clicks.ts";
import type { SessionScope } from "../host/scope.ts";
import { chipText, replaceChips, replaceParted } from "../messages/chips.ts";
import type { Passage } from "../replies/reply.ts";
import type { AttachmentItem, ChipTarget } from "./items.ts";

/** What a click on a chip does. */
export interface ChipActions {
  /** Shows one of some attachments beside the chat; from there the others can be reached. */
  open(items: readonly AttachmentItem[], start: AttachmentItem): void;
  /** Shows a passage where it stands. */
  show(quote: Passage): void;
  edit(id: number): void;
}

/** Marks an address as one of ours; the system opens a file without looking at this part. */
const MARK = "#pi-";
/** An address no application answers to, for what must not open outside: a script, or a picture without a file. */
const PRIVATE = "pi-rich:";

/** The attachments of one message or of the draft. Its labels are links, and drawing them reads no file. */
export class ChipGroup {
  readonly #links: ChipLinks;
  readonly #id: string;
  #targets: readonly ChipTarget[] = [];
  #items: () => readonly AttachmentItem[] = () => [];
  #last: { readonly rows: readonly string[]; readonly linked: readonly string[] } | undefined;

  constructor(links: ChipLinks, id: string) {
    this.#links = links;
    this.#id = id;
  }

  /** `items` makes what the viewer shows of the files among the targets, once somebody clicks. */
  set(targets: readonly ChipTarget[], items: () => readonly AttachmentItem[]): this {
    this.#items = items;
    const same = ({ label, path, quote, edit }: ChipTarget, index: number): boolean => {
      const last = this.#targets[index];
      return label === last?.label && path === last.path && quote === last.quote && edit === last.edit;
    };
    if (targets.length === this.#targets.length && targets.every(same)) return this;
    this.#targets = targets;
    this.#last = undefined;
    return this;
  }

  /** `text` as a link to the attachment with this label. */
  link(text: string, label: string): string {
    const index = this.#targets.findIndex((target) => target.label === label);
    const target = this.#targets[index];
    if (!target || !getCapabilities().hyperlinks) return text;
    const mark = `${this.#id}-${index}`;
    const file = target.path && this.#links.address(target.path);
    return hyperlink(text, file ? `${file}${MARK}${mark}` : `${PRIVATE}${mark}`);
  }

  /** Links the chips in rendered rows. Rows that did not change come back as the same array, which Pi's caches rely on. */
  rows(rows: readonly string[]): readonly string[] {
    if (!this.#targets.length) return rows;
    if (this.#last?.rows === rows) return this.#last.linked;
    const linked = rows.map((row) => replaceChips(row, (chip, shown) => this.link(shown, chipText(chip))));
    for (let i = 1; i < linked.length; i++)
      [linked[i - 1], linked[i]] = replaceParted(linked[i - 1]!, linked[i]!, (label, part) =>
        this.link(part, label),
      ) ?? [linked[i - 1]!, linked[i]!];
    this.#last = { rows, linked };
    return linked;
  }

  open(index: number, outside = modifierHeld()): void {
    const { label, path, quote, edit } = this.#targets[index] ?? {};
    const { actions } = this.#links;
    if (edit !== undefined) actions.edit(edit);
    else if (quote) actions.show(quote);
    else if (outside && path) this.#links.openOutside(path);
    else {
      const items = this.#items();
      const item = items.find((other) => other.label === label);
      if (item) actions.open(items, item);
    }
  }
}

/**
 * Makes the label of an attachment clickable, wherever it stands: in the editor, above it, in a sent message. A click
 * shows the attachment beside the chat, Command+click opens the file itself in the user's application.
 */
export class ChipLinks {
  readonly actions: ChipActions;
  readonly #scope: SessionScope;
  readonly #groups = new Map<string, ChipGroup>();
  /** The addresses of files the system may open; undefined for those it must not. */
  readonly #addresses = new Map<string, string | undefined>();

  constructor(scope: SessionScope, actions: ChipActions) {
    this.#scope = scope;
    this.actions = actions;
  }

  /** The group of a message or the draft, the same for each time it is drawn. */
  group(id: string): ChipGroup {
    const group = this.#groups.get(id) ?? new ChipGroup(this, id);
    this.#groups.set(id, group);
    return group;
  }

  address(path: string): string | undefined {
    if (!this.#addresses.has(path)) this.#addresses.set(path, clickTarget(path));
    return this.#addresses.get(path);
  }

  openOutside(path: string): void {
    void this.#scope.openOutside(path);
  }

  /** A click on an address; false when it is none of ours. */
  open(url: string, outside: boolean): boolean {
    const [, id, index] = /(?:^pi-rich:|#pi-)([\w-]+)-(\d+)$/.exec(url) ?? [];
    const group = id === undefined ? undefined : this.#groups.get(id);
    group?.open(Number(index), outside);
    return group !== undefined;
  }

  clear(): void {
    this.#groups.clear();
    this.#addresses.clear();
  }
}
