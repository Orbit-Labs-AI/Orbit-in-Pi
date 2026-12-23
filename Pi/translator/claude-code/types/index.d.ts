// The mod's $.state contract. Transcript drawings are keyed by the id
// of the row that shows them, never by shared text: the stored message id
// (`row:<uuid>`), the block id the terminal draws it under once an earlier
// message held several blocks (`row:<first 24 characters of the uuid><block index
// in 12 hex digits>`), or the id a remote surface draws that row under, as the
// session's transcript gives it (`row:<message id>-t<n>`, `row:<source uuid>`).
// Until a row has such a record, a prompt still waiting for its row is matched by
// exactly the text the row shows, never guessed.
// A Chinese answer drawn under a reply row; under a surface's id it keeps the
// row's text, which tells the row's block from another block of its message:
export type TranslatorAnswer = { translated: string; text?: string };
// The Chinese original drawn under the English prompt the model received, which
// is what a row showing the original on a remote surface is given instead:
export type TranslatorPrompt = { original: string; translated: string; submitted?: string };
// Per session (`session:<id>`), so that a copy of the module reloaded mid-session
// picks up where the old copy left off:
// a translated prompt whose stored row has not appeared yet (typed mid-turn),
export type TranslatorWaiting = { text: string; original: string; translated: string; requestId: string };
// saved pairs for the prompt history (put-backs, replay); never part of model context,
export type TranslatorRecall = TranslatorPrompt & { requestId?: string; model?: string; thinkingLevel?: string };
// the last reply row stored in the current turn (cleared when a main-loop turn starts),
export type TranslatorReply = { uuid: string; text: string; block?: number; turnId?: string };
// the answer steps taken for translation, so that each is translated once,
export type TranslatorHandled = { turnId: string; steps?: (number | string | null)[] };
// Task/selection drawings have a separate session + tool/agent identity, never
// an invented transcript UUID. These values cannot replace delivered reports.
export type TranslatorDisplay = { kind: "tool" | "agent"; id: string };
export type TranslatorTask = {
  original: string;
  translated: string;
  turnId?: string;
  inputDisplay?: boolean;
  submitted?: string;
};
// answers taken but not translated yet, which a copy loaded by a reload resumes,
export type TranslatorPending = {
  sessionId: string;
  turnId: string;
  step?: number | string;
  answer: string;
  row?: string;
  block?: number;
  model?: string;
  owner: string;
  agentId?: string;
  display?: TranslatorDisplay;
  selection?: boolean;
};
// and session settings kept in memory only (TRANSLATOR_NO_PERSIST=1).
export type TranslatorModes = { [setting: string]: boolean | string };

declare module "claude-code" {
  interface PluginState {
    translator: {
      answers: StateFamily<TranslatorAnswer>;
      prompts: StateFamily<TranslatorPrompt>;
      tasks: StateFamily<TranslatorTask[]>;
      waiting: StateFamily<TranslatorWaiting[]>;
      recall: StateFamily<TranslatorRecall[]>;
      reply: StateFamily<TranslatorReply>;
      handled: StateFamily<TranslatorHandled>;
      pending: StateFamily<TranslatorPending[]>;
      memory: StateFamily<TranslatorModes>;
    };
  }
}
