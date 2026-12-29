import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { clean } from "../format.ts";
import { clip } from "../kit/layout/cells.ts";
import { WORDS } from "./words.ts";

/** Pi's own spinner repaints every 80 ms, so this costs less than what it replaces. */
const FRAME_MS = 120;
/** A dot that opens into a flower and closes again, resting at both ends. */
const PULSE = [..."···✢✳✶✻✽✽✽✻✶✳✢"];
/** How many letters the light covers that runs across each new word. */
const GLOW = 3;
const WORD_MS = 5_000;
/** It outlasts the thinking by this much, so that a quick call between two thoughts does not make it blink. */
const LINGER_MS = 1_000;

interface IndicatorSettings {
  enabled(): boolean;
  columns?(): number | undefined;
  /** The user's own words; none for the built-in ones. */
  words(): readonly string[];
}

const reasons = ({ model, thinkingLevel }: ExtensionContext): boolean =>
  model?.reasoning === true && thinkingLevel !== "off";

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function letters(word: string, width: number): string[] {
  const label = clip(word, Math.max(0, width - 5)) + "…";
  return Array.from(characters.segment(label), ({ segment }) => segment);
}

/** Words that change while the model thinks. Each one shows once before any comes again, and none twice in a row. */
class WordPicker {
  #unused: string[] = [];
  #last = "";

  pick(words: readonly string[]): string {
    const left = this.#unused.filter((word) => words.includes(word));
    const unused = left.length ? left : [...words];
    const fresh = unused.length > 1 ? unused.filter((word) => word !== this.#last) : unused;
    this.#last = fresh[Math.floor(Math.random() * fresh.length)] ?? "";
    this.#unused = unused.filter((word) => word !== this.#last);
    return this.#last;
  }
}

/**
 * Shows in Pi's working indicator that the model thinks: a pulsing glyph and a word that changes as the thinking goes
 * on. Pi's own indicator is back once the model writes, calls a tool or is done.
 */
export class ThinkingIndicator {
  readonly #settings: IndicatorSettings;
  readonly #picker = new WordPicker();
  /** Where the indicator is up; undefined while Pi's own shows. */
  #ctx: ExtensionContext | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #shownAt = 0;
  /** When the thinking began; undefined while the model does something else. */
  #thinkingSince: number | undefined;
  #restingSince = 0;
  #word = { text: "", letters: [] as string[], width: -1, stage: 0, since: 0 };
  /** Tools the provider's agent runs by itself inside a request. */
  readonly #agentTools = new Set<string>();

  constructor(settings: IndicatorSettings) {
    this.#settings = settings;
  }

  /**
   * A model that reasons is thinking until it shows something. Many send nothing meanwhile, or only an empty thinking
   * block, and one that skips the thinking answers at once.
   */
  requestStarted(ctx: ExtensionContext): void {
    this.#agentTools.clear();
    this.rest();
    if (reasons(ctx)) this.#think(ctx);
  }

  /** `thinking_end` decides nothing: DeepSeek and Kimi send it after the text or tool call that ended the thinking. */
  replyUpdated(update: AssistantMessageEvent, ctx: ExtensionContext): void {
    switch (update.type) {
      case "thinking_start":
        this.#think(ctx);
        break;
      case "thinking_delta":
        if (update.delta.trim()) this.#think(ctx);
        break;
      case "text_delta":
        if (update.delta.trim()) this.rest();
        break;
      case "toolcall_start":
      case "toolcall_delta":
        this.rest();
        break;
      default:
    }
  }

  /** Antigravity runs tools of its own inside a request, which only its provider events tell. */
  providerEvent(data: { type?: unknown; toolCallId?: unknown; status?: unknown }, ctx: ExtensionContext): void {
    const { type, toolCallId, status } = data;
    if ((type !== "tool_call" && type !== "tool_call_update") || typeof toolCallId !== "string") return;
    if (status === "pending" || status === "in_progress") {
      this.#agentTools.add(toolCallId);
      this.rest();
    } else if (this.#agentTools.delete(toolCallId) && !this.#agentTools.size && reasons(ctx)) this.#think(ctx);
  }

  rest(): void {
    if (this.#thinkingSince === undefined) return;
    this.#thinkingSince = undefined;
    this.#restingSince = performance.now();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#thinkingSince = undefined;
    const ui = this.#ctx;
    this.#ctx = undefined;
    try {
      ui?.ui.setWorkingIndicator();
      ui?.ui.setWorkingMessage();
    } catch {
      // Pi replaced the session, and its indicator with it.
    }
  }

  #think(ctx: ExtensionContext): void {
    if (this.#thinkingSince !== undefined || ctx.mode !== "tui" || !this.#settings.enabled()) return;
    const now = performance.now();
    const up = this.#ctx !== undefined;
    this.#thinkingSince = now;
    this.#ctx = ctx;
    // Still up from the thinking before: its word stays for its time, unless it tells of a long thinking that is over.
    if (!up || this.#word.stage > 0) this.#nextWord(now);
    if (up) return;
    this.#shownAt = now;
    this.#timer = setInterval(() => this.#draw(), FRAME_MS).unref();
    this.#draw();
  }

  #nextWord(now: number): void {
    const own = this.#settings.words();
    const thought = now - (this.#thinkingSince ?? now);
    const stage = own.length ? 0 : WORDS.findLastIndex(({ after }) => thought >= after);
    const words = own.length ? own : (WORDS[stage]?.words ?? []);
    const text = clean(this.#picker.pick(words)).replace(/(?:…|\.{3})$/, "");
    this.#word = { text, letters: [], width: -1, stage, since: now };
  }

  #draw(): void {
    const now = performance.now();
    const thinking = this.#thinkingSince !== undefined;
    if (!this.#ctx || (!thinking && now - this.#restingSince >= LINGER_MS)) {
      this.stop();
      return;
    }
    if (thinking && now - this.#word.since >= WORD_MS) this.#nextWord(now);
    try {
      const { ui, thinkingLevel } = this.#ctx;
      // The color Pi gives its own indicator in the border of the editor.
      const paint = ui.theme.getThinkingBorderColor(thinkingLevel ?? "off");
      const width = this.#settings.columns?.() ?? process.stdout.columns ?? 32;
      if (this.#word.width !== width) {
        this.#word.width = width;
        this.#word.letters = letters(this.#word.text, width);
      }
      const { letters: shown, since } = this.#word;
      // The light enters at the end of the word and leaves at its start, a letter with each frame.
      const passed = Math.floor((now - since) / FRAME_MS);
      const glow = Math.max(0, shown.length - passed);
      const rest = Math.max(0, shown.length + GLOW - passed);
      const text = (from: number, to?: number): string => shown.slice(from, to).join("");
      const glyph = PULSE[Math.floor((now - this.#shownAt) / FRAME_MS) % PULSE.length] ?? "";
      ui.setWorkingIndicator({ frames: [paint(glyph)] });
      ui.setWorkingMessage(paint(text(0, glow)) + ui.theme.fg("text", text(glow, rest)) + paint(text(rest)));
    } catch {
      this.stop();
    }
  }
}
