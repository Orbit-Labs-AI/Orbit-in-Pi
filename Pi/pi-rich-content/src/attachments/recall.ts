import { getImageDimensions } from "@earendil-works/pi-tui";
import type { SessionScope } from "../host/scope.ts";
import { chipText, hasChip, splitReferences, uniqueChips, withoutReferences } from "../messages/chips.ts";
import { imagesOf, textOf, type Content } from "../messages/content.ts";
import { isImage, type Attachment } from "./attachment.ts";
import type { PromptEditor } from "./editor-contract.ts";
import { promptOf, sentPrompts, type SentPrompt } from "./sent.ts";
import type { AttachmentStore } from "./store.ts";

const holds = (known: readonly Attachment[], items: readonly Attachment[]): boolean =>
  items.every((item) =>
    known.some(
      (other) =>
        other.id === item.id &&
        (isImage(item) ? isImage(other) && other.base64 === item.base64 : other.path === item.path),
    ),
  );

/** Brings the attachments of an earlier prompt back when its text returns to the editor. */
export class PromptRecall {
  readonly #scope: SessionScope;
  readonly #store: AttachmentStore;
  readonly #changed: () => void;
  /** The prompt that was taken back last; its attachments go when it is left unchanged. */
  #recalled: { readonly text: string; readonly items: readonly Attachment[] } | undefined;

  constructor(scope: SessionScope, store: AttachmentStore, changed: () => void) {
    this.#scope = scope;
    this.#store = store;
    this.#changed = changed;
  }

  /** Pi puts the text of this message into the editor next, in a new session for a fork. */
  goingBack(entryId: string): void {
    const entry = this.#scope.ctx.sessionManager.getEntry(entryId);
    const own = entry?.type === "message" && entry.message.role === "user" ? entry.message.content : undefined;
    sentPrompts().expected = own === undefined ? undefined : this.#promptIn(own);
  }

  /** Pi keeps the prompts of a session in its input history, so their attachments stay at hand too. */
  sessionEnds(): void {
    for (const content of this.#sessionPrompts().reverse())
      if (!sentPrompts().addOlder(this.#promptIn(content))) return;
  }

  /**
   * The user submitted a prompt; `draft` is what the editor shows by now. Pi runs the input handlers at once, except for
   * prompts it queues during a compaction: theirs run only when it sends them.
   */
  submitted(text: string, draft: string): void {
    const items = this.#store.active(text);
    // When Pi is idle, it also fills the history from the session: the draft's attachments are not those of such a text.
    if (items.length && !this.#scope.ctx.isIdle()) {
      this.#store.submit(items, text);
      sentPrompts().add({ body: text.trim(), text: text.trim(), items });
    }
    this.#store.prune(text, draft);
  }

  /** Pi puts a text into the editor: that of a message the user goes back to, or prompts out of its queue. */
  returned(text: string): string {
    const { expected } = sentPrompts();
    sentPrompts().expected = undefined;
    if (expected?.text === text) return this.#takeBack(text, expected);
    const queued = this.#store.active(text);
    this.#store.takeBack(queued);
    return withoutReferences(text, queued);
  }

  /** Browsing the history brings the attachments of the prompt shown, and takes away those of one left unchanged. */
  browse(editor: PromptEditor, direction: 1 | -1, navigate: () => void): void {
    const before = editor.getText();
    const index = editor.historyIndex;
    navigate();
    const text = editor.getText();
    if (editor.historyIndex === index && text === before) return;
    if (index !== -1 && this.#recalled?.text === before) this.#store.remove(this.#recalled.items);
    if (editor.historyIndex === -1 || !hasChip(text)) return;
    const shown = this.#takeBack(text, this.#sentWith(text));
    if (shown !== text) editor.setTextInternal(shown, direction === -1 ? "start" : "end");
  }

  /** The session's user messages with attachments, those on the current branch last: the history keeps the others too. */
  #sessionPrompts(): Content[] {
    const { sessionManager } = this.#scope.ctx;
    return [...sessionManager.getEntries(), ...sessionManager.getBranch()].flatMap((entry) =>
      entry.type === "message" && entry.message.role === "user" && hasChip(textOf(entry.message.content))
        ? [entry.message.content]
        : [],
    );
  }

  #promptIn(content: Content): SentPrompt {
    return promptOf(textOf(content), imagesOf(content), {
      known: (image) => sentPrompts().picture(image),
      dimensions: ({ data, mimeType }) => getImageDimensions(data, mimeType) ?? undefined,
      file: (path, id) => this.#store.describe(path, id),
    });
  }

  #sentWith(text: string): SentPrompt | undefined {
    const lately = sentPrompts().find(text);
    // A prompt that still waits has its attachments in the store, and is later than any in the session.
    if (lately && holds(this.#store.active(lately.text), lately.items)) return lately;
    const same = this.#sessionPrompts().findLast((content) => {
      const sent = textOf(content);
      return sent === text || (sent.startsWith(`${text}\n\n[`) && splitReferences(sent).body === text);
    });
    const here = same && this.#promptIn(same);
    // The process knows more about the same pictures: their files and original sizes.
    return here && !(lately && holds(lately.items, here.items)) ? here : lately;
  }

  /** The text of an earlier prompt, once its attachments are in the draft again. What is gone is said now, before it is sent. */
  #takeBack(text: string, prompt: SentPrompt | undefined): string {
    if (!this.#scope.enabled || !this.#scope.settings.get("attachments.enabled")) return text;
    const { text: shown, items } = this.#store.restore(prompt?.items ?? [], prompt?.body ?? text);
    this.#recalled = { text: shown, items };
    const gone = uniqueChips(shown)
      .filter(({ id }) => !items.some((item) => item.id === id))
      .map(chipText)
      // Its reference line is still in the text, so the model gets the file all the same.
      .filter((chip) => !shown.includes(`${chip.slice(0, -1)}: `));
    if (gone.length) {
      const [are, them] = gone.length > 1 ? ["are", "them"] : ["is", "it"];
      const message = `${gone.join(", ")} ${are} no longer at hand and will not be sent. Paste ${them} again.`;
      this.#scope.notify(message, "warning");
    }
    this.#changed();
    return shown;
  }
}
