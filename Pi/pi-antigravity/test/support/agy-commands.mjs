import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const TOKEN = ".gemini/antigravity-cli/antigravity-oauth-token-unified";
const URL_TEXT = "Open this URL:\n\n  https://accounts.google.com/o/oauth2/auth?state=fake\n\nPaste the code:\n";

const inHome = (path) => join(process.env.HOME, path);

function status() {
  try {
    return { stdout: `Signed in as ${JSON.parse(readFileSync(inHome(TOKEN), "utf8")).email} (Google OAuth).\n` };
  } catch {
    return { stderr: "Error: not signed in; run 'agy login' to sign in\n", code: 1 };
  }
}

/** The code a user pastes is their email here. */
async function login() {
  process.stdout.write(URL_TEXT);
  let code = "";
  for await (const chunk of process.stdin) code += chunk;
  if (!code.includes("@")) return { stderr: "Error: the code is wrong\n", code: 1 };
  mkdirSync(dirname(inHome(TOKEN)), { recursive: true });
  writeFileSync(inHome(TOKEN), JSON.stringify({ email: code.trim() }));
  writeFileSync(inHome(".gemini/antigravity-unified-session"), "");
  return status();
}

const COMMANDS = {
  "login --status": status,
  "login --no-browser": login,
  logout: () => {
    rmSync(inHome(TOKEN), { force: true });
    return { stdout: "Signed out.\n" };
  },
};

/** What a command of agy's prints; `answers` replace what this one does by itself. */
export async function runCommand(command, { version, answers = {} }) {
  const known = answers[command];
  if (known !== undefined) return typeof known === "string" ? { stdout: known } : known;
  if (command === "--version") return { stdout: `${version}\n` };
  return (await COMMANDS[command]?.()) ?? { stderr: `unknown command ${command}`, code: 1 };
}
