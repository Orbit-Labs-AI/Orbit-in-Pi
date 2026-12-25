import { closingSigns, completion, opens } from "./closers.ts";
import { Document, isBlank } from "./document.ts";
import type { NativeEditor } from "./editor-host.ts";
import { backspace, closeFence, indent, newline, outdent, type Draft, type Edit } from "./edits.ts";
import { mayBecomeMarker, written, type Marker, type Offer, type Place } from "./offer.ts";
import type { FieldScreen } from "./screen.ts";

/** A path on its way to the cursor: Tab completes it, also in an item. */
const PATH = /(?:^|[\s"'(])[^\s"'(]*\/[^\s]*$/;

/** What Pi's editor does with a key. */
type Native = () => void;

const read = ({ col, line, lines }: Draft, from: Document): Place => ({ draft: new Document(lines, from), line, col });

/** What keys do in one editor. A method does the work of its key, or leaves it to Pi by calling `native`. */
export class FieldKeys {
  readonly #editor: NativeEditor;
  readonly #screen: FieldScreen;
  /** The offer that was made last, and what it was made for. */
  #made: (Place & { readonly lines: readonly string[]; readonly offer: Offer }) | undefined;

  constructor(editor: NativeEditor, screen: FieldScreen) {
    this.#editor = editor;
    this.#screen = screen;
  }

  /** An offer holds for one place in one text of one draft: any other edit ends it, and elsewhere there is none. */
  get offer(): Offer {
    const { cursorCol, cursorLine, lines } = this.#editor.state;
    const made = this.#made;
    if (made?.lines !== lines || made.line !== cursorLine || made.col !== cursorCol) return {};
    return made.draft === this.#here.draft ? made.offer : {};
  }

  /** The closing signs that show. Without room beside the cursor there are none, for the eye and for the keys. */
  get closing(): string {
    const { closing } = this.offer;
    return closing && this.#screen.fits(closing) ? closing : "";
  }

  newLine(native: Native): void {
    const { marker } = this.offer;
    const { col, draft, line } = marker ?? this.#here;
    const next = newline(draft, { line, col });
    const text = draft.text[line] ?? "";
    // The line was split with nothing behind the cursor: marks are offered, and only the indentation of code is text.
    const below = next?.line === line + 1 && next.lines[line] === text.slice(0, col);
    const split = !marker && below && isBlank(text.slice(col));
    const to = next && split ? read(next, draft) : undefined;
    if (to?.draft.lines[to.line]?.block.kind === "blank") {
      native();
      this.#offer({ marker: { ...to, plain: this.#here.draft.text } });
    } else if (!next || (marker && !next.col)) native();
    else this.#change(next, marker);
  }

  backspace(native: Native): void {
    const { braces, closing } = this.offer;
    const { col } = this.#here;
    // Nothing is in the argument: all the braces go.
    if (braces?.open === col - 1) this.#replace(braces.open, col + braces.rest.length, "");
    else if (!this.#restructure(backspace)) {
      native();
      this.#goOn({ braces, closing });
    }
  }

  tab(native: Native): void {
    const { col, draft, line } = this.offer.marker ?? this.#here;
    const command = completion(draft, { line, col });
    // Pi completes a file or a path, also one it is still looking for.
    const searches = this.#editor.isInTriggerContext() || PATH.test(draft.text[line]?.slice(0, col) ?? "");
    if (command?.braces) {
      const open = col + command.rest.length;
      this.#replace(col, col, command.rest + command.braces, open + 1);
      this.#offer({ braces: { rest: command.braces.slice(1), open } });
    } else if (command) this.#replace(col, col, command.rest);
    else if (searches || !draft.lines[line]?.item) native();
    else this.#restructure(indent);
  }

  outdent(native: Native): void {
    if (!this.#restructure(outdent)) native();
  }

  type(character: string, native: Native): void {
    const { braces, closing, marker, taken = marker } = this.offer;
    const { col, draft, line } = this.#here;
    const fence = closeFence(draft, { line, col }, character);
    if (fence) this.#apply(fence);
    else if (character && braces?.rest.startsWith(character)) {
      this.#replace(col, col + character.length, character);
      this.#offer({
        braces: { rest: braces.rest.slice(character.length), open: character === "{" ? col : braces.open },
      });
    } else {
      const typed = taken && !marker ? (draft.text[line]?.slice(taken.col, col) ?? "") : "";
      if (taken) this.#put(written(taken, typed, character));
      native();
      this.#goOn({ braces, closing, taken: mayBecomeMarker(typed + character) ? taken : undefined }, opens(character));
    }
  }

  /** Text that is not typed, such as a paste. Pi has made it a step of its undo already. */
  insert(text: string, native: Native): void {
    const { marker } = this.offer;
    // A long paste is inserted as a label; what it begins with is in what the label stands for.
    const draft = marker && written(marker, "", this.#editor.expandPasteMarkers(text));
    if (draft?.col) {
      this.#put(draft);
      this.#editor.pushUndoSnapshot();
    }
    native();
  }

  /** Takes over closing signs that show, one or all of them. */
  accept(count: number, native: Native): void {
    const signs = this.closing.slice(0, count);
    if (!signs) native();
    else {
      this.#replace(this.#here.col, Infinity, signs);
      this.#goOn({ closing: signs });
    }
  }

  get #here(): Place {
    const { cursorCol: col, cursorLine: line, lines } = this.#editor.state;
    return { draft: this.#screen.view.read(lines), line, col };
  }

  #offer(offer: Offer): void {
    this.#made = { ...this.#here, lines: this.#editor.state.lines, offer };
  }

  /** What is offered around the text goes on after a key at its place. */
  #goOn({ braces, closing, taken }: Offer, opened = false): void {
    const { col, draft, line } = this.#here;
    const atEnd = line === draft.text.length - 1 && col === draft.text[line]?.length;
    const signs = (closing || opened) && atEnd ? closingSigns(draft, line) : "";
    this.#offer({ braces, taken, closing: signs });
  }

  #restructure(edit: Edit): boolean {
    const { marker } = this.offer;
    const { col, draft, line } = marker ?? this.#here;
    const next = edit(draft, { line, col });
    if (next) this.#change(next, marker);
    return next !== undefined;
  }

  /** An edit around a marker that is only offered changes the offer, as long as nothing but its line is concerned. */
  #change(next: Draft, marker: Marker | undefined): void {
    if (marker && next.lines.length === marker.plain.length)
      this.#offer(next.col ? { marker: { ...read(next, marker.draft), plain: marker.plain } } : {});
    else this.#apply(next);
  }

  /** Puts words in place of a part of the line with the cursor. */
  #replace(from: number, to: number, words: string, col = from + words.length): void {
    const { draft, line } = this.#here;
    const text = draft.text[line] ?? "";
    this.#apply({ lines: draft.text.with(line, text.slice(0, from) + words + text.slice(to)), line, col });
  }

  /** One step of Pi's undo, however much an edit changes. */
  #apply(next: Draft): void {
    const editor = this.#editor;
    const { text } = this.#here.draft;
    const changes = text.length !== next.lines.length || text.some((before, index) => before !== next.lines[index]);
    editor.cancelAutocomplete();
    editor.exitHistoryBrowsing();
    if (changes) editor.pushUndoSnapshot();
    editor.lastAction = null;
    this.#put(next);
    if (changes) editor.onChange?.(editor.getText());
  }

  #put({ col, line, lines }: Draft): void {
    this.#editor.state.lines = [...lines];
    this.#editor.state.cursorLine = line;
    this.#editor.setCursorCol(col);
  }
}
