import { definePackage } from "./kit/package.ts";

export const IDENTITY = definePackage(import.meta.url, {
  product: "Pi Notify",
  command: "notify",
  dataDir: "pi-notify",
});
