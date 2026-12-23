import { definePackage } from "./kit/package.ts";

export const IDENTITY = definePackage(import.meta.url, {
  product: "Pi Metrics",
  command: "metrics",
  dataDir: "pi-metrics",
});
