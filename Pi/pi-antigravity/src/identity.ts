import { definePackage } from "./kit/package.ts";

export const IDENTITY = definePackage(import.meta.url, {
  product: "Pi Antigravity",
  command: "agy",
  dataDir: "pi-antigravity",
});

export const ABOUT =
  "Pi Antigravity: accounts, usage, models, settings, AGY's own commands (swarm, boost, goal, plan …), panes, update";

/** Every account is a provider of its own, such as `antigravity-1`. Early releases had one provider of this bare name. */
export const PROVIDER_ID = "antigravity";
export const PROVIDER_API = "antigravity-acp";
