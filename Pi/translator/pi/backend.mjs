import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fallbackFamily } from "../shared/core.mjs";

export function finalResponse(jsonLines) {
  let last;
  for (const line of jsonLines.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === "message_end" && event.message?.role === "assistant") last = event.message;
  }
  if (!last) throw new Error("Translation backend returned no assistant response");
  return last;
}

export async function completeWithPi(context, { signal, config }) {
  const managed = join(homedir(), ".pi/agent/bin/pi");
  const binary = process.env.TRANSLATOR_PI || (existsSync(managed) ? managed : "pi");
  const args = [
    "--mode",
    "json",
    "--no-session",
    "--no-extensions",
    "--no-mcp",
    "--no-tools",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--no-approve",
    "--offline",
    "--thinking",
    config.thinkingLevel,
    "--system-prompt",
    context.systemPrompt,
    // --no-context-files alone does not suppress APPEND_SYSTEM.md.
    "--append-system-prompt",
    "",
  ];
  if (config.model) args.push(...(config.provider ? ["--provider", config.provider] : []), "--model", config.model);
  return await new Promise((resolveResult, reject) => {
    const child = spawn(binary, args, {
      cwd: tmpdir(),
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      signal,
      killSignal: "SIGKILL",
      env: { ...process.env, TRANSLATOR_DISABLE: "1" },
    });
    let stdout = "",
      outputBytes = 0,
      stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      outputBytes += Buffer.byteLength(chunk);
      if (outputBytes > 8 * 1024 * 1024) {
        child.kill("SIGKILL");
        reject(new Error("Translation backend output exceeded its limit"));
        return;
      }
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-1000);
    });
    child.on("error", reject);
    child.stdin.on("error", (error) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.on("close", (code) => {
      if (code !== 0) {
        // Pi may exit nonzero after reporting a structured provider error.
        try {
          const response = finalResponse(stdout);
          if (["error", "length"].includes(response.stopReason)) {
            resolveResult(response);
            return;
          }
        } catch {
          /* Startup/configuration failures have no provider response. */
        }
        reject(
          new Error(
            `Pi translation backend exited ${code ?? "on a signal"}${stderr ? "; check Pi login/model configuration" : ""}`,
          ),
        );
        return;
      }
      try {
        resolveResult(finalResponse(stdout));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(context.messages[0].content[0].text);
  });
}

export function piCompletion() {
  const used = {};
  const name = (reply) => (reply?.provider && reply?.model ? `${reply.provider}/${reply.model}` : reply?.model);
  return {
    used,
    complete: async (context, options) => {
      const reply = await completeWithPi(context, options);
      used.provider ??= reply?.provider;
      used.model ??= reply?.model;
      return reply;
    },
    fallback: async (context, options) => {
      const { provider = used.provider, model = used.model } = options.config.model ? options.config : {};
      const reply = await completeWithPi(context, {
        ...options,
        config: { ...options.config, provider, model: fallbackFamily(model ?? "") },
      });
      used.fallback = name(reply) ?? fallbackFamily(model ?? "");
      return reply;
    },
  };
}
