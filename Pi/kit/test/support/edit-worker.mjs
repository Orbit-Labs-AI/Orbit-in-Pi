import { workerData } from "node:worker_threads";
import { toggle } from "../../src/settings/setting.ts";
import { SettingsStore } from "../../src/settings/store.ts";

const { root, shared, key, dataDir } = workerData;
const gate = new Int32Array(shared);
const barrier = toggle(false, {});
let entered = false;
barrier.decode = (value) => {
  if (!entered) {
    entered = true;
    // Meet inside the old read/write gap; a serialized writer can finish without its peer.
    if (Atomics.add(gate, 0, 1) === 0) Atomics.wait(gate, 0, 1, 500);
    else Atomics.notify(gate, 0);
  }
  return value;
};
const store = new SettingsStore(
  { "x.a": toggle(false, {}), "x.b": toggle(false, {}), "x.barrier": barrier },
  { identity: { dataDir }, agentDir: root },
);
store.set("x." + key, true);
store.updateSection("accounts", (current = []) => [...current, key]);
