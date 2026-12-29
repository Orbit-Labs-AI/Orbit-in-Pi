import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

// Exercise Chrome's window targets and input without bringing a browser in front of the person running the tests.
const { spawn } = childProcess;
childProcess.spawn = function (file, args, options) {
  if (Array.isArray(args) && args.includes("--remote-debugging-pipe") && !args.includes("--headless=new"))
    return spawn(file, ["--headless=new", ...args], options);
  return spawn(file, args, options);
};
syncBuiltinESMExports();
