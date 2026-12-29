import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";

/** So long a restarted Pi may take. Then the pane goes; a Pi that comes later opens one of its own. */
const PATIENCE_MS = 120_000;
const LOOK_MS = 1000;

// Node opens unused streams on exit. On macOS that can block forever once Rex has closed the terminal.
const { stdin, stdout, stderr } = process;
if (!stdin.isTTY || !stdout.isTTY || !stderr.isTTY) process.exit(1);
const [, program, address, session] = process.argv;
const { OSC7577_TOKEN: token, REX_BLOCK: block } = process.env;
// Only the program itself may say how to start it again, nothing it runs.
delete process.env.OSC7577_TOKEN;

if (token && session) report();
if (address === "--resume") waitForPi();
else lend();

/**
 * Tells the terminal which command brings this pane back after a restart. Rex runs it only if the user trusts exactly
 * this: see setup/rex.ts and https://www.superlogical.com/rex/docs/build/program-resume.
 */
function report() {
  const encoded = (text) => Buffer.from(text).toString("base64");
  const body = [
    `pid=${process.pid}`,
    `time=${Math.floor(Date.now() / 1000)}`,
    `argv=${["node", program, "--resume", session].map(encoded).join()}`,
    `cwd=${encoded(process.cwd())}`,
  ].join(":");
  const mac = createHash("sha256").update(`${body}:${token}`).digest("hex");
  stdout.write(`\x1b]7577;${body}:mac=${mac}\x1b\\`);
}

/** Lends the terminal to the viewer: only its name, its size and its end go through the socket. */
function lend() {
  const tty = execFileSync("/usr/bin/tty", { stdio: [stdin.fd, "pipe", "ignore"], encoding: "utf8" }).trim();
  const socket = createConnection(address);
  const tell = (message) => socket.write(JSON.stringify({ v: 2, ...message }) + "\n");
  const size = () => ({ columns: stdout.columns, rows: stdout.rows });
  socket.on("error", () => process.exit(1));
  socket.on("close", () => process.exit(0));
  socket.resume();
  tell({ type: "terminal", tty, ...size() });
  stdout.on("resize", () => tell({ type: "resize", ...size() }));
  for (const signal of ["SIGHUP", "SIGTERM"]) {
    process.once(signal, () => {
      tell({ type: "ended" });
      socket.end();
    });
  }
}

/**
 * Rex is back and has started this again. Pi opens the viewer in its place as soon as it is back as well: only Pi ever
 * opens one, so the two cannot compete. Until then this keeps the place, as long as Pi's record says that it is wanted.
 */
function waitForPi() {
  if (!block?.startsWith("block:") || !/^[\w-]+$/.test(session)) process.exit(1);
  const file = join("viewer", `${session}.json`);
  let title;
  const wanted = () => {
    try {
      const { stand, title: name } = JSON.parse(readFileSync(file, "utf8"));
      return stand.block === block ? String(name).replace(/\p{C}/gu, "") : undefined;
    } catch {
      return undefined;
    }
  };
  const draw = () => {
    // Without wrapping, a long title ends at the edge.
    const lines = `\x1b[2;2H${title}\x1b[3;2H\x1b[2mWaiting for Pi · q closes this pane\x1b[22m`;
    stdout.write(`\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[2J${lines}\x1b[?7h`);
  };
  /** This is a job of the user's shell, which would stay in the pane if the program only ended. */
  const close = () => {
    clearInterval(looking);
    execFile("rex", ["--autostart=false", "block", "close", block], { timeout: 5000 }, () => {
      stdout.write("\x1b[?25h\x1b[?1049l");
      stdin.setRawMode(false);
      process.exit();
    });
  };
  const looking = setInterval(() => wanted() === undefined && close(), LOOK_MS);
  setTimeout(close, PATIENCE_MS);
  stdin.setRawMode(true);
  stdin.on("data", (keys) => {
    if (!/^(?:q|\x1b|\x03|\x04)$/i.test(String(keys))) return;
    if (wanted() !== undefined) rmSync(file, { force: true });
    close();
  });
  title = wanted();
  if (title === undefined) return close();
  draw();
  stdout.on("resize", draw);
}
