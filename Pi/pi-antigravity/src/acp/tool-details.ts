import { basename } from "node:path";
import type { JsonRecord } from "../kit/json.ts";
import { firstLine, joined } from "../text/lines.ts";
import {
  asNonEmptyString,
  asRecord,
  booleanValue,
  field,
  firstField,
  firstString,
  plainObject,
  trimmedString,
} from "../values.ts";
import type { ArtifactWriteMeta, AskQuestionItem } from "./types.ts";

export const PATH_ARGUMENTS = ["Path", "path", "AbsolutePath", "TargetFile", "file_path"];
const OTHER_ARGUMENTS = ["toolSummary", "CommandLine", "command", "Query", "query", "url"];
const MAX_SUMMARY = 120;

function general(args: JsonRecord): string | undefined {
  const file = firstField(args, PATH_ARGUMENTS);
  return file ? basename(file) : OTHER_ARGUMENTS.map((name) => firstLine(args[name])).find(Boolean);
}

/** What a call does, for the tools whose arguments say it in a way of their own. */
const SUMMARIES: Readonly<Record<string, (args: JsonRecord) => string | undefined>> = {
  swarm: (args) => joined(...["action", "name", "title"].map((name) => trimmedString(args[name]))) || general(args),
  post_message: ({ text }) => firstLine(text, MAX_SUMMARY),
  invoke_subagent: ({ Role, TypeName, Prompt }) => {
    const task = trimmedString(Prompt)?.replace(/^\*\*[^*\n]+\*\*:?\s*/, "");
    return [trimmedString(Role) ?? trimmedString(TypeName), firstLine(task, 100)].filter(Boolean).join(": ");
  },
  run_command: ({ CommandLine }) => {
    const command = firstLine(CommandLine, MAX_SUMMARY);
    return command && `$ ${command}`;
  },
  run_workflow: ({ Description, description, ScriptPath }) =>
    firstLine(Description ?? description ?? ScriptPath, MAX_SUMMARY),
};

/** What a call does, in one line; undefined when its arguments do not say. */
export const toolSummary = (name: string, args: JsonRecord): string | undefined =>
  (Object.hasOwn(SUMMARIES, name) ? SUMMARIES[name] : general)?.(args) || undefined;

function optionLabel(option: unknown): string | undefined {
  const { label, text, value } = asRecord(option);
  return typeof option === "string" ? asNonEmptyString(option) : firstString(label, text, value);
}

function question(raw: unknown): AskQuestionItem | undefined {
  const entry = asRecord(raw);
  const asked = firstString(entry.question, entry.Question);
  if (!asked) return undefined;
  const options = entry.options ?? entry.Options;
  const several = [entry.is_multi_select, entry.isMultiSelect, entry.multi_select].includes(true);
  return {
    question: asked,
    options: (Array.isArray(options) ? options : []).flatMap((option) => optionLabel(option) ?? []),
    ...field("isMultiSelect", several),
  };
}

export function askQuestionsOf(name: string, args: JsonRecord = {}): AskQuestionItem[] | undefined {
  const raw = args.questions ?? args.Questions;
  if (name !== "ask_question" || !Array.isArray(raw)) return undefined;
  const questions = raw.flatMap((entry) => question(entry) ?? []);
  return questions.length ? questions : undefined;
}

export function artifactOf(args: JsonRecord = {}): ArtifactWriteMeta | undefined {
  const raw = plainObject(args.ArtifactMetadata ?? args.artifactMetadata ?? args.artifact_metadata);
  if (!raw) return undefined;
  const userFacing = booleanValue(raw.UserFacing) ?? booleanValue(raw.userFacing);
  const requestFeedback = booleanValue(raw.RequestFeedback) ?? booleanValue(raw.requestFeedback);
  const artifact: ArtifactWriteMeta = {
    ...field("path", firstString(raw.Path, raw.path, args.Path, args.path, args.TargetFile, args.AbsolutePath)),
    ...field("summary", firstString(raw.Summary, raw.summary)),
    ...(userFacing === undefined ? {} : { userFacing }),
    ...(requestFeedback === undefined ? {} : { requestFeedback }),
  };
  return Object.keys(artifact).length ? artifact : undefined;
}
