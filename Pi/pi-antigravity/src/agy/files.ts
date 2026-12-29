import { homedir } from "node:os";
import { join } from "node:path";

export const agyGeminiDir = (home: string = homedir()): string => process.env.AGY_GEMINI_DIR || join(home, ".gemini");

/** The data folder of the agy the user runs in a terminal; each account of Pi has one of its own. */
export const agyAppDataDir = (home?: string): string =>
  process.env.AGY_APP_DATA_DIR || join(agyGeminiDir(home), "antigravity-cli");

export const agyConversationDbPath = (conversationId: string, appDataDir: string): string =>
  join(appDataDir, "conversations", `${conversationId}.db`);

export const agyBrainDir = (conversationId: string, appDataDir: string): string =>
  join(appDataDir, "brain", conversationId);

export const agySwarmDir = (coordinatorId: string, appDataDir: string): string =>
  join(agyBrainDir(coordinatorId, appDataDir), ".system_generated", "swarm");

export const agySwarmMembersPath = (coordinatorId: string, appDataDir: string): string =>
  join(agySwarmDir(coordinatorId, appDataDir), "members.json");

export const agySwarmBoardPath = (coordinatorId: string, appDataDir: string): string =>
  join(agySwarmDir(coordinatorId, appDataDir), "board.jsonl");

export const agySwarmPlanPath = (coordinatorId: string, appDataDir: string): string =>
  join(agySwarmDir(coordinatorId, appDataDir), "plan.json");

export const agySwarmSidecarScript = (appDataDir: string): string =>
  join(appDataDir, "builtin", "plugins", "swarm", "sidecars", "swarm_board", "main.mjs");

export const agyMetricsSidecarScript = (home?: string): string =>
  join(agyGeminiDir(home), "config", "plugins", "metrics", "sidecars", "metrics_pane", "main.mjs");

export const agySidecarRegisterLoader = (home?: string): string =>
  join(agyGeminiDir(home), "config", "node_modules", "sidecar_sdk", "register_loader.js");
