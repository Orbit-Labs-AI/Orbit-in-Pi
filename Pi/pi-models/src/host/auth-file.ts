import { resolve } from "node:path";
import { isRecord } from "../kit/json.ts";
import { JsonFile } from "./json-file.ts";

export type SignIn = "oauth" | "api_key";
export type SignIns = ReadonlyMap<string, SignIn>;

/** An API key as Pi stores it: the key itself, a template over `env` and Pi's environment, or a command. */
export interface StoredKey {
  readonly key: string;
  readonly env: ReadonlyMap<string, string>;
}

export function storedKey(credential: unknown): StoredKey | undefined {
  if (!isRecord(credential) || credential.type !== "api_key" || typeof credential.key !== "string") return undefined;
  const env = Object.entries(isRecord(credential.env) ? credential.env : {});
  return {
    key: credential.key.trim(),
    env: new Map(env.flatMap(([name, value]) => (typeof value === "string" ? [[name, value]] : []))),
  };
}

export class AuthFile extends JsonFile {
  constructor(agentDir: string) {
    super(resolve(agentDir, "auth.json"));
  }

  signIns(): SignIns {
    return new Map(
      Object.entries(this.read()).flatMap(([id, credential]) => {
        const type = isRecord(credential) ? credential.type : undefined;
        return type === "oauth" || type === "api_key" ? [[id, type] as const] : [];
      }),
    );
  }
}
