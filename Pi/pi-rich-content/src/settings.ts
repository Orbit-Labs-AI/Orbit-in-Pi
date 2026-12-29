import { IDENTITY } from "./identity.ts";
import { isRecord } from "./kit/json.ts";
import { absolutePath, choice, count, shortcut, toggle } from "./kit/settings/setting.ts";
import { SettingsStore, type SettingsSchema } from "./kit/settings/store.ts";

const REVISION = 5;

const about = (group: string) => (label: string, description: string) => ({ group, label, description });
const general = about("General");
const rendering = about("Rendering");
const input = about("Input");
const attachments = about("Attachments");
const replies = about("Replies");
const artifacts = about("Artifacts");
const shortcuts = about("Shortcuts");
const updates = about("Updates");

const SCHEMA = {
  "general.enabled": toggle(true, {
    ...general(IDENTITY.product, "Master switch. Off restores native rendering, editing and paste."),
    formerly: ["enabled"],
  }),
  "prompt.latex": toggle(true, general("LaTeX prompt", "Ask the model to write mathematics as $...$ and $$...$$.")),
  "render.math": choice(
    "auto",
    ["auto", "text"],
    rendering(
      "Math",
      "auto typesets formulas as images where the terminal can show them; text keeps Unicode text math.",
    ),
  ),
  "render.diagrams": choice(
    "auto",
    ["auto", "on", "off"],
    rendering("Mermaid", "auto follows Pi's Mermaid setting; on renders complete diagrams; off shows their source."),
  ),
  "render.html": toggle(
    true,
    rendering(
      "HTML",
      "Render inline and block HTML (<b>, <br>, <kbd>, <sup>, <details>, <table>, …); off shows the tags.",
    ),
  ),
  "render.images": toggle(
    true,
    rendering(
      "Answer images",
      "Thumbnails for standalone images in answers (local files inside the working directory).",
    ),
  ),
  "render.layout": toggle(true, rendering("Layout", "Ruled headings, aligned tables, task lists and framed panels.")),
  "render.frames": choice(
    "open",
    ["open", "boxed"],
    rendering(
      "Code frames",
      "open draws code and text panels without side borders, so a selection copies only their content; boxed draws full boxes.",
    ),
  ),
  "render.cjkBold": toggle(
    true,
    rendering(
      "CJK bold",
      "Bold labels such as **结论： **Passed, whose colon is followed by a space Markdown does not allow there.",
    ),
  ),
  "render.fileLinks": toggle(
    true,
    rendering("File links", "Paths in `code`, such as `src/main.ts:12`, open the file when they name an existing one."),
  ),
  "render.placeholders": choice(
    "auto",
    ["auto", "on", "off"],
    rendering(
      "Placeholders",
      "Kitty Unicode placeholders: auto detects Ghostty, Kitty and Rex; off uses top-level block images only.",
    ),
  ),
  "render.browser": absolutePath(
    rendering(
      "Browser",
      "Absolute Chrome or Chromium executable for artifacts, documents and Mermaid; empty discovers it automatically.",
    ),
  ),
  "input.mode": choice(
    "rich",
    ["rich", "source"],
    input(
      "Input view",
      "rich shows Markdown as it will look while you write it; source shows the text with its marks.",
    ),
  ),
  "input.assist": toggle(
    true,
    input(
      "Typing assist",
      "Lists, quotes and code go on with a new line, Tab and Shift+Tab move list items, brackets close and Tab completes LaTeX commands. What you do not use is not sent.",
    ),
  ),
  "input.dock": toggle(false, input("Draft dock", "A separate rendered preview of the whole draft above the editor.")),
  "attachments.enabled": toggle(
    true,
    attachments(
      "Attachments",
      "Pasted, dropped or Ctrl+V files become [Image #N], [PDF #N], [Word #N] … chips instead of paths.",
    ),
  ),
  "attachments.files": toggle(
    true,
    attachments(
      "File chips",
      "Also turn PDFs, documents, spreadsheets, slides and other files into chips; off keeps their paths.",
    ),
  ),
  "attachments.mentions": toggle(
    true,
    attachments(
      "Images picked with @",
      "An image chosen from the @ file list becomes an [Image #N] chip and is sent with its path; undo brings the plain path back.",
    ),
  ),
  "attachments.sendImages": toggle(
    true,
    attachments("Send image data", "Attach image bytes to the prompt; off sends the local file paths instead."),
  ),
  "attachments.compress": choice(
    "balanced",
    ["off", "high", "balanced", "small"],
    attachments(
      "Image compression",
      "Size targets: high 2576 px, balanced 2000 px / 1.5 MB, small 1568 px / 600 KB. GIFs, failures and timeouts can pass the original to Pi.",
    ),
  ),
  "attachments.preview": toggle(
    true,
    attachments("Draft thumbnails", "Thumbnails of the attached images above the editor."),
  ),
  "attachments.transcript": toggle(
    true,
    attachments(
      "Sent thumbnails",
      "Attachment chips and thumbnails below sent user messages, including resumed sessions.",
    ),
  ),
  "attachments.maxMB": count(
    20,
    { min: 1, max: 50, steps: [5, 10, 20, 32, 50] },
    attachments("Max image size", "Largest accepted image file, in MB."),
  ),
  "replies.bar": toggle(
    true,
    replies(
      "Bar beside a selection",
      "Show Reply, Ask aside and Select beside a selection in the chat, a page or a document. Their shortcuts work either way.",
    ),
  ),
  "artifacts.enabled": toggle(true, {
    ...artifacts("Artifacts", "Give the model a tool that shows pages and documents inside Pi; off removes it."),
    reload: true,
  }),
  "viewer.place": choice(
    "pane",
    ["pane", "dock", "window"],
    artifacts(
      "Viewer",
      "Move the open viewer between a terminal pane and fullscreen Pi’s dock. If neither works, use a private browser window.",
    ),
  ),
  "artifacts.open": choice(
    "side",
    ["side", "full", "off"],
    artifacts(
      "New artifacts open",
      "side opens a new artifact automatically (beside the chat, or below when narrow), full uses the whole screen in Pi's dock, off waits until you open it.",
    ),
  ),
  "artifacts.libraries": toggle(
    true,
    artifacts(
      "Libraries and fonts",
      "Only pages the model creates with HTML may contact the listed CDNs and Google Fonts. Files open offline.",
    ),
  ),
  "artifacts.picture": toggle(
    true,
    artifacts(
      "Picture for the model",
      "The artifact tool returns a screenshot of the page or file. With pictures off it returns text and errors instead.",
    ),
  ),
  "keys.viewer": shortcut(
    { mac: "ctrl+shift+v", other: "ctrl+alt+v" },
    shortcuts(
      "Viewer",
      "Toggle the viewer. A waiting artifact comes first. Hiding the terminal viewer keeps your place for ten minutes. Empty disables the shortcut.",
    ),
  ),
  "keys.place": shortcut(
    { mac: "ctrl+shift+e", other: "ctrl+alt+e" },
    shortcuts(
      "Move the viewer",
      "Move the viewer between a separate pane and fullscreen Pi. Empty disables the shortcut.",
    ),
  ),
  "keys.approve": shortcut(
    { mac: "ctrl+shift+i", other: "ctrl+alt+i" },
    shortcuts(
      "Approve images",
      "Allow previews of local draft images outside the working directory. Empty disables it.",
    ),
  ),
  "keys.source": shortcut(
    { mac: "ctrl+shift+s", other: "ctrl+alt+s" },
    shortcuts("Markdown source", "Switch the input field between rendered Markdown and its source. Empty disables it."),
  ),
  "keys.attachments": shortcut(
    { mac: "ctrl+shift+a", other: "ctrl+alt+p" },
    shortcuts("Attachments", "Open the attachments in the viewer. Empty disables it."),
  ),
  "keys.select": shortcut(
    { mac: "ctrl+shift+x", other: "ctrl+alt+x" },
    shortcuts("Select blocks", "Choose one or more blocks in the chat or viewer. Empty disables the shortcut."),
  ),
  "keys.reply": shortcut(
    { mac: "ctrl+shift+r", other: "ctrl+alt+r" },
    shortcuts(
      "Reply",
      "Reply to the selected text in the chat or viewer; without a selection, pick from the last answer or the clipboard. Empty disables it.",
    ),
  ),
  "keys.aside": shortcut(
    { mac: "ctrl+shift+q", other: "ctrl+alt+q" },
    shortcuts(
      "Ask aside",
      "Ask about the selected text in a side conversation; in one, take its answer back to the main chat. Empty disables it.",
    ),
  ),
  "update.check": toggle(
    false,
    updates("Update check", "Check npm for a newer release when Pi starts, at most once a day."),
  ),
} satisfies SettingsSchema;

export type Settings = SettingsStore<typeof SCHEMA>;
export type ShortcutKey = Extract<keyof typeof SCHEMA, `keys.${string}`>;
export type Compression = (typeof SCHEMA)["attachments.compress"]["values"][number];

export const createSettings = (agentDir: string): Settings =>
  new SettingsStore(SCHEMA, {
    agentDir,
    identity: IDENTITY,
    revision: REVISION,
    migrate(record) {
      if (isRecord(record.viewer) && record.viewer.place === "auto") {
        delete record.viewer.place;
        if (!Object.keys(record.viewer).length) delete record.viewer;
      }
      if (!Object.hasOwn(record, "enabled")) return;
      const current = record.general ?? {};
      if (!isRecord(current)) return;
      if (!Object.hasOwn(current, "enabled")) current.enabled = record.enabled;
      record.general = current;
      delete record.enabled;
    },
  });
