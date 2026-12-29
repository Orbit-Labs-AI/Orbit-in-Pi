import fs from "node:fs";

// A stand-in for tmux: keeps each session it started in FAKE_TMUX_STATE with what its screen shows
// (AGY's setup, prompt, then the requested view) and appends each call to FAKE_TMUX_LOG.
const args = process.argv.slice(2);

const { FAKE_TMUX_LOG: logFile, FAKE_TMUX_STATE: stateFile } = process.env;

fs.appendFileSync(logFile, `${JSON.stringify(args)}\n`);

const sessions = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : {};

// Like tmux, a target "=name" names a session exactly and "=name:" its active pane.
const target = args[args.indexOf(args[0] === "new-session" ? "-s" : "-t") + 1];

const name = target?.replace(/^=/, "").replace(/:$/, "");

const session = sessions[name];
const client = "/dev/ttys001";

if (args[0] === "-V") process.stdout.write("tmux 3.8a\n");
else if (args[0] === "has-session") process.exitCode = session ? 0 : 1;
else if (args[0] === "new-session")
  sessions[name] = { typed: "", screen: "Welcome to Antigravity CLI!\nChoose your color scheme:" };
else if (args[0] === "list-clients" && session) process.stdout.write(`${client} ${session.writable ? 0 : 1}`);
else if (args[0] === "switch-client" && session && args.includes(client) && args.includes("-r")) {
  session.writable = !session.writable;
  // The user chooses once the pane takes keys.
  if (session.writable) session.screen = "? for shortcuts · shift+tab to cycle";
} else if (args[0] === "kill-session") delete sessions[name];
else if (args[0] === "capture-pane") process.stdout.write(`${session?.screen ?? ""}\n`);
else if (args[0] === "send-keys" && !session?.writable) process.exitCode = 1;
else if (args[0] === "send-keys" && session && args.includes("-l")) session.typed += args.at(-1);
else if (args[0] === "send-keys" && session && args.at(-1) === "Enter") {
  session.screen = `${session.typed} · esc to close`;
  session.typed = "";
}

fs.writeFileSync(stateFile, JSON.stringify(sessions));
