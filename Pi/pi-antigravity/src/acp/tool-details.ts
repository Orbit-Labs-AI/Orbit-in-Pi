import type { JsonRecord } from "../kit/json.ts";
import { asNonEmptyString, asRecord, booleanValue, field, firstString, plainObject } from "../values.ts";
import type { ArtifactWriteMeta, AskQuestionItem } from "./types.ts";

export const PATH_ARGUMENTS = ["Path", "path", "AbsolutePath", "TargetFile", "file_path"];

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
