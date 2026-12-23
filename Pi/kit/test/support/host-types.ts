import type { VersionRecord } from "../../src/lifecycle/record.ts";
import type { Exec } from "../../src/rex/client.ts";

declare const run: Exec;
const result = await run("rex", ["whoami"], { timeout: 1000 });
// @ts-expect-error Pi reports a numeric exit code, not truthiness.
const success: boolean = result.code;
void success;
declare const install: VersionRecord;
// @ts-expect-error Extra state must be decoded by the package that owns it.
const ready: boolean = install.extra.ready;
void ready;
