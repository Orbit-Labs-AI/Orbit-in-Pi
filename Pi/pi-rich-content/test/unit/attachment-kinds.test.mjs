import assert from "node:assert/strict";
import { test } from "node:test";
import { namedType } from "../../src/files/types.ts";
import { KIND_LABELS, chipText } from "../../src/messages/chips.ts";

test("every file type maps to its chip kind by extension, and anything else is a file", () => {
  const cases = {
    "report.pdf": "pdf",
    "notes.docx": "word",
    "letter.rtf": "word",
    "data.xlsx": "sheet",
    "table.csv": "sheet",
    "deck.pptx": "slides",
    "talk.key": "slides",
    "bundle.zip": "archive",
    "backup.tar.gz": "archive",
    "voice.m4a": "audio",
    "song.flac": "audio",
    "clip.mp4": "video",
    "screen.mov": "video",
    LICENSE: "file",
    "script.sh": "file",
  };
  for (const [name, kind] of Object.entries(cases)) assert.equal(namedType(`/tmp/${name}`)?.kind, kind, name);
  assert.equal(namedType("/tmp/REPORT.PDF")?.kind, "pdf", "extensions match in any case");
});

test("each kind has its own chip label", () => {
  assert.deepEqual(
    Object.keys(KIND_LABELS).map((kind) => chipText({ kind, id: 3 })),
    [
      "[Image #3]",
      "[PDF #3]",
      "[Word #3]",
      "[Sheet #3]",
      "[Slides #3]",
      "[Archive #3]",
      "[Audio #3]",
      "[Video #3]",
      "[Folder #3]",
      "[File #3]",
      "[Reply #3]",
    ],
  );
});
