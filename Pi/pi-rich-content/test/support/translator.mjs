import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY_CARD = fileURLToPath(new URL("../../../../Pi/translator/pi/card.mjs", import.meta.url));

/** Translator's card module: the repository copy, or PI_RICH_CONTENT_TRANSLATOR_CARD (formerly PI_TRANSLATOR_CARD_PATH). */
export function translatorCardPath(env = process.env) {
  const configured = env.PI_RICH_CONTENT_TRANSLATOR_CARD ?? env.PI_TRANSLATOR_CARD_PATH;
  try {
    if (configured !== undefined && !configured.trim()) throw new Error("The translator card override is empty.");
    const path = configured ? resolve(configured.replace(/^~(?=\/|$)/, homedir())) : REPOSITORY_CARD;
    const file = realpathSync(path);
    if (!statSync(file).isFile()) throw new Error(`Not a regular file: ${path}`);
    return file;
  } catch (error) {
    throw new Error(
      `Translator card required for regression tests: ${error.message}\n` +
        "Use the repository Pi/translator/pi/card.mjs, or set PI_RICH_CONTENT_TRANSLATOR_CARD to a standalone Translator installation's pi/card.mjs.",
      { cause: error },
    );
  }
}

const path = translatorCardPath();
export const { createTranslationCard } = await import(pathToFileURL(path).href);
if (typeof createTranslationCard !== "function") {
  throw new Error(`Translator card at ${path} must export createTranslationCard.`);
}
