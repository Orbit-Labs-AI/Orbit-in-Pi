/** One of several Pi processes that start at the same moment: takes accounts over, saves one of its own, prints the notes. */
import { once } from "node:events";
import { AccountBook } from "../../src/accounts/account-book.ts";
import { takeOverAccounts } from "../../src/accounts/takeover.ts";
import { openSettings } from "../../src/settings.ts";

const [agentDir, number] = process.argv.slice(2);
const settings = openSettings(agentDir);
const book = new AccountBook(settings);
const own = { id: `deepseek-api-${number}`, base: "deepseek", auth: "api_key", account: `API key ${number}` };
process.send("ready");
await once(process, "message");
const notes = takeOverAccounts(agentDir, book, settings);
book.add({ channels: [own], labels: {} });
process.send(notes);
process.disconnect();
