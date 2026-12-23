import { definePackage } from "./kit/package.ts";

export const PROVIDER_ID = "google-decisions";

export const IDENTITY = definePackage(import.meta.url, {
  product: "Pi Models",
  // It registers no command: /login, /model and /scoped-models do the work.
  command: "models",
  dataDir: "pi-models",
});

/** `pi --pi-models-uninstall` removes the package, in place of the command it does not have. */
export const UNINSTALL_FLAG = "pi-models-uninstall";
