import { definePackage } from "./kit/package.ts";

export const IDENTITY = definePackage(import.meta.url, {
  product: "Pi Background Task",
  command: "bg",
  dataDir: "pi-background-task",
  legacyPackageNames: ["pi-background-task"],
});
