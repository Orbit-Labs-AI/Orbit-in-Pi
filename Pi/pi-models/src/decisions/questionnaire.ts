import type { ClassifierAnswer, ClassifierQuestion } from "@earendil-works/pi-ai";
import { isRecord, type JsonRecord } from "../kit/json.ts";

type Questions = { [Q in ClassifierQuestion as Q["type"]]: Q };
type Answers = { [A in ClassifierAnswer as A["type"]]: A };
type Kind = keyof Questions & keyof Answers;

/** How one kind of question reads in the Decisions API, and its answer in Pi. */
interface Codec<K extends Kind> {
  readonly type: string;
  readonly answers: string;
  criteria(question: Questions[K]): unknown;
  read(answer: JsonRecord, question: Questions[K]): Answers[K];
}

const CODECS: { readonly [K in Kind]: Codec<K> } = {
  bool: {
    type: "noul",
    answers: "a yes/no answer",
    criteria: ({ criteria }) => {
      const given = {
        ...(criteria?.true ? { true_description: criteria.true } : {}),
        ...(criteria?.false ? { false_description: criteria.false } : {}),
      };
      return Object.keys(given).length ? given : undefined;
    },
    read: ({ noul, confidence }) => {
      if (confidence !== undefined) bounded(confidence, "confidence");
      return { type: "bool", probability: bounded(noul, "noul") };
    },
  },
  choice: {
    type: "choice",
    answers: "a choice",
    criteria: ({ criteria }) => criteria,
    read: ({ choice, probabilities, confidence }, { criteria }) => {
      if (typeof choice !== "string" || !choice || !Object.hasOwn(criteria, choice))
        throw new Error("its choice is not one of the options");
      const labels = Object.keys(criteria);
      if (!isRecord(probabilities) || Object.keys(probabilities).length !== labels.length)
        throw new Error("its choice is incomplete");
      const known = labels.map((label) => {
        if (!Object.hasOwn(probabilities, label)) throw new Error("its choice is incomplete");
        return [label, bounded(probabilities[label], label)] as const;
      });
      return {
        type: "choice",
        choice,
        probabilities: Object.fromEntries(known),
        confidence: bounded(confidence, "confidence"),
      };
    },
  },
  score: {
    type: "score",
    answers: "a score",
    criteria: ({ criteria }) => criteria,
    read: ({ score, confidence }, { criteria }) => ({
      type: "score",
      score: bounded(score, "score", criteria.length - 1),
      confidence: bounded(confidence, "confidence"),
    }),
  },
};

function bounded(value: unknown, name: string, high = 1): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`its ${name} is no number`);
  if (value < 0 || value > high) throw new Error(`its ${name} is outside 0 to ${high}`);
  return value;
}

function encode<K extends Kind>(kind: K, question: Questions[K]): object {
  const { type, criteria } = CODECS[kind];
  return { type, instructions: question.instructions, criteria: criteria(question) };
}

function decode<K extends Kind>(kind: K, question: Questions[K], id: string, answer: unknown): ClassifierAnswer {
  if (!isRecord(answer)) throw new Error(`Gemini Decisions did not answer ${id}`);
  const { type, answers, read } = CODECS[kind];
  if (answer.type !== type) throw new Error(`Gemini Decisions did not return ${answers} for ${id}`);
  try {
    return read(answer, question);
  } catch (error) {
    throw new Error(`Gemini Decisions returned an invalid answer for ${id}: ${(error as Error).message}`);
  }
}

const SIMPLE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_ID = 64;

function substitute(id: string, index: number, taken: ReadonlySet<string>): string {
  const base = `q${index}_${id.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, MAX_ID);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base.slice(0, MAX_ID - String(n).length - 1)}_${n}`;
  return name;
}

/** The questions of one request, under ids the API accepts. */
export class Questionnaire {
  readonly #entries: readonly { readonly id: string; readonly name: string; readonly question: ClassifierQuestion }[];

  constructor(questions: Readonly<Record<string, ClassifierQuestion>>) {
    const taken = new Set(Object.keys(questions).filter((id) => SIMPLE_ID.test(id)));
    this.#entries = Object.entries(questions).map(([id, question], index) => {
      const name = SIMPLE_ID.test(id) ? id : substitute(id, index, taken);
      taken.add(name);
      return { id, name, question };
    });
  }

  // Object.fromEntries keeps an id such as __proto__ an ordinary key.
  get wire(): Record<string, object> {
    return Object.fromEntries(this.#entries.map(({ name, question }) => [name, encode(question.type, question)]));
  }

  read(answers: JsonRecord): Record<string, ClassifierAnswer> {
    return Object.fromEntries(
      this.#entries.map(({ id, name, question }) => [
        id,
        decode(question.type, question, id, Object.hasOwn(answers, name) ? answers[name] : undefined),
      ]),
    );
  }
}
