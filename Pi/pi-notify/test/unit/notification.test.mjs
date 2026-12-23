import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

/** Other projects read the module by this path and load it with require. */
const MODULE = createRequire(import.meta.url).resolve("../../shared/notification.js");
const { createNotifier, LIMITS } = createRequire(import.meta.url)(MODULE);

function harness({ permission = "granted", constructorError, closeError } = {}) {
  const instances = [];
  const errors = [];
  class Notification {
    static permission = permission;
    static requests = 0;
    static async requestPermission() {
      this.requests++;
      this.permission = "granted";
      return this.permission;
    }
    constructor(title, options) {
      if (constructorError) throw constructorError;
      this.title = title;
      this.options = options;
      this.closes = 0;
      instances.push(this);
    }
    close() {
      this.closes++;
      if (closeError) throw closeError;
      this.onclose?.();
    }
  }
  const notifier = createNotifier({
    Notification,
    onError: (error) => {
      errors.push(error);
    },
  });
  return { Notification, instances, errors, notifier };
}

function assertReleased(notification) {
  for (const name of ["onclick", "onerror", "onclose"]) assert.equal(notification[name], null);
}

const flushCallbacks = () => new Promise((resolve) => setImmediate(resolve));

test("CommonJS source can run without browser, Node, Electron or shell globals", () => {
  const source = readFileSync(MODULE, "utf8");
  const module = { exports: {} };
  runInNewContext(source, { module }, { timeout: 1000 });
  assert.equal(typeof module.exports.createNotifier, "function");
  const notifier = module.exports.createNotifier();
  assert.equal(notifier.notify({ title: "Offline" }).status, "unsupported");
  const { Notification, instances } = harness();
  const injected = module.exports.createNotifier({ Notification });
  assert.equal(injected.notify({ title: "Injected" }).status, "submitted");
  assert.equal(instances.length, 1);
  injected.dispose();
});

test("creation is lazy and submitted is not a display/delivery claim", () => {
  const { notifier, Notification, instances, errors } = harness();
  assert.equal(instances.length, 0);
  assert.equal(Notification.requests, 0);
  const result = notifier.notify({
    title: "Build finished",
    body: "Review results",
    tag: "job-1",
    icon: "https://invalid/",
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "submitted");
  assert.equal(typeof result.close, "function");
  assert.equal(instances[0].title, "Build finished");
  assert.deepEqual(instances[0].options, { body: "Review results", tag: "job-1" });
  assert.deepEqual(errors, []);
  notifier.dispose();
});

test("notification text is bounded by Unicode code points, with no surrogate split", () => {
  const { notifier, instances } = harness();
  notifier.notify({ title: "🦊".repeat(1000), body: "中".repeat(1000), tag: "x".repeat(1000) });
  assert.equal(instances[0].title, "🦊".repeat(LIMITS.title));
  assert.equal(instances[0].options.body, "中".repeat(LIMITS.body));
  assert.equal(instances[0].options.tag, "x".repeat(LIMITS.tag));
  assert.equal(LIMITS.title, 120);
  assert.equal(LIMITS.body, 500);
  assert.equal(LIMITS.tag, 128);
  notifier.dispose();
});

test("text remains literal; controls are removed and blank titles get a neutral default", () => {
  const { notifier, instances } = harness();
  notifier.notify({ title: "\0\n \x1b", body: '  <b>Text</b>\nnext\x07\x9b" & \\  ', tag: "\0" });
  assert.equal(instances[0].title, "Notification");
  assert.deepEqual(instances[0].options, { body: '<b>Text</b> next  " & \\' });
  notifier.dispose();
});

test("missing fields have safe defaults without stringifying host objects", () => {
  const { notifier, instances } = harness();
  assert.equal(notifier.notify().ok, true);
  assert.equal(instances[0].title, "Notification");
  assert.deepEqual(instances[0].options, { body: "" });
  for (const input of [null, "text", { title: 1 }, { body: {} }, { tag: [] }, { onClick: true }]) {
    assert.equal(notifier.notify(input).status, "invalid");
  }
  assert.equal(instances.length, 1);
  notifier.dispose();
});

for (const permission of ["default", "denied"]) {
  test(`${permission} permission never sends or prompts implicitly`, () => {
    const { notifier, instances, Notification, errors } = harness({ permission });
    const result = notifier.notify({ title: "No popup" });
    assert.equal(result.ok, false);
    assert.equal(result.status, `permission-${permission}`);
    assert.equal(errors[0], result);
    assert.equal(instances.length, 0);
    assert.equal(Notification.requests, 0);
  });
}

test("unsupported constructors or unknown permissions fail closed", async () => {
  for (const Notification of [
    undefined,
    {},
    class {},
    class {
      static permission = "unknown";
    },
  ]) {
    const notifier = createNotifier({ Notification });
    assert.equal(notifier.notify({ title: "No fallback" }).status, "unsupported");
    assert.equal((await notifier.requestPermission()).status, "unsupported");
  }
});

test("permission is rechecked for every send", () => {
  const { notifier, instances, Notification } = harness();
  assert.equal(notifier.notify({ title: "Allowed" }).ok, true);
  Notification.permission = "denied";
  assert.equal(notifier.notify({ title: "Denied now" }).status, "permission-denied");
  assert.equal(instances.length, 1);
  notifier.dispose();
});

test("permission requests are explicit and do not send a notification", async () => {
  const { notifier, instances, Notification } = harness({ permission: "default" });
  assert.deepEqual(await notifier.requestPermission(), { ok: true, status: "granted" });
  assert.equal(Notification.requests, 1);
  assert.equal(instances.length, 0);
  assert.equal(notifier.notify({ title: "Now allowed" }).status, "submitted");
  assert.equal(Notification.requests, 1);
  notifier.dispose();
});

for (const permission of ["granted", "denied"]) {
  test(`explicit permission check does not reprompt when ${permission}`, async () => {
    const { notifier, Notification } = harness({ permission });
    const result = await notifier.requestPermission();
    assert.equal(result.status, permission === "granted" ? "granted" : "permission-denied");
    assert.equal(Notification.requests, 0);
  });
}

for (const permission of ["default", "denied", "unexpected"]) {
  test(`permission prompt result ${permission} does not imply permission granted`, async () => {
    const { notifier, instances, Notification } = harness({ permission: "default" });
    Notification.requestPermission = async () => permission;
    const result = await notifier.requestPermission();
    assert.equal(result.ok, false);
    assert.equal(result.status, permission === "unexpected" ? "unsupported" : `permission-${permission}`);
    assert.equal(instances.length, 0);
  });
}

test("unavailable or rejected permission methods are reported without throwing", async () => {
  const { notifier, Notification, errors } = harness({ permission: "default" });
  Notification.requestPermission = undefined;
  assert.equal((await notifier.requestPermission()).status, "unsupported");
  Notification.requestPermission = async () => {
    throw new Error("private host error");
  };
  assert.equal((await notifier.requestPermission()).status, "error");
  assert.equal(errors.length, 2);
  assert.doesNotMatch(errors[1].message, /private host error/);
});

test("throwing permission getters fail safely", async () => {
  const { notifier, Notification, instances } = harness();
  Object.defineProperty(Notification, "permission", {
    get() {
      throw new Error("host failed");
    },
  });
  assert.equal(notifier.notify({ title: "Test" }).status, "error");
  assert.equal((await notifier.requestPermission()).status, "error");
  assert.equal(instances.length, 0);
});

test("constructor failure returns a bounded diagnostic without host exception data", () => {
  const { notifier, instances, errors } = harness({ constructorError: new Error("private body".repeat(1000)) });
  const result = notifier.notify({ title: "Test" });
  assert.equal(result.ok, false);
  assert.equal(result.status, "error");
  assert.equal(errors[0], result);
  assert.equal(instances.length, 0);
  assert.ok(result.message.length < 200);
  assert.doesNotMatch(result.message, /private body/);
});

test("native error events report asynchronously and release the notification", () => {
  const { notifier, instances, errors } = harness();
  assert.equal(notifier.notify({ title: "Submitted, not displayed" }).ok, true);
  const onerror = instances[0].onerror;
  onerror(new Error("not shown"));
  onerror();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].status, "error");
  assert.equal(instances[0].closes, 1);
  assertReleased(instances[0]);
  notifier.dispose();
  assert.equal(instances[0].closes, 1);
});

test("click callback runs once and closes/releases the native notification", () => {
  const { notifier, instances, errors } = harness();
  let clicks = 0;
  const result = notifier.notify({
    title: "Open task",
    onClick: () => {
      clicks++;
    },
  });
  const onclick = instances[0].onclick;
  onclick();
  onclick();
  result.close();
  assert.equal(clicks, 1);
  assert.equal(instances[0].closes, 1);
  assertReleased(instances[0]);
  assert.deepEqual(errors, []);
});

test("sync and async click callback failures cannot escape into the host", async () => {
  for (const onClick of [
    () => {
      throw new Error("sync");
    },
    async () => {
      throw new Error("async");
    },
  ]) {
    const { notifier, instances, errors } = harness();
    notifier.notify({ title: "Test", onClick });
    assert.doesNotThrow(() => instances[0].onclick());
    await flushCallbacks();
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /click callback failed/);
    assertReleased(instances[0]);
  }
});

test("diagnostic callback failures are isolated too", async () => {
  for (const onError of [
    () => {
      throw new Error("sync");
    },
    async () => {
      throw new Error("async");
    },
  ]) {
    const notifier = createNotifier({ onError });
    assert.equal(notifier.notify({ title: "Unsupported" }).status, "unsupported");
    await flushCallbacks();
  }
});

test("closing manually or through a host event removes retained handlers", () => {
  const { notifier, instances } = harness();
  const first = notifier.notify({ title: "Manual close" });
  first.close();
  first.close();
  assert.equal(instances[0].closes, 1);
  assertReleased(instances[0]);
  notifier.notify({ title: "Host closed" });
  instances[1].onclose();
  assertReleased(instances[1]);
  notifier.dispose();
  assert.equal(instances[0].closes, 1);
  assert.equal(instances[1].closes, 0);
});

test("dispose is idempotent, closes owned notifications and blocks all later work", async () => {
  const { notifier, instances, errors, Notification } = harness();
  let clicks = 0;
  notifier.notify({
    title: "One",
    onClick: () => {
      clicks++;
    },
  });
  notifier.notify({ title: "Two" });
  const lateClick = instances[0].onclick;
  const lateError = instances[1].onerror;
  notifier.dispose();
  notifier.dispose();
  lateClick();
  lateError();
  for (const notification of instances) {
    assert.equal(notification.closes, 1);
    assertReleased(notification);
  }
  assert.equal(notifier.notify({ title: "Never submitted" }).status, "disposed");
  assert.equal((await notifier.requestPermission()).status, "disposed");
  assert.equal(Notification.requests, 0);
  assert.equal(instances.length, 2);
  assert.equal(clicks, 0);
  assert.deepEqual(errors, []);
});

test("disposing during a pending permission prompt does not revive the notifier", async () => {
  const { notifier, Notification, instances, errors } = harness({ permission: "default" });
  let resolve;
  Notification.requestPermission = () =>
    new Promise((done) => {
      resolve = done;
    });
  const permission = notifier.requestPermission();
  notifier.dispose();
  resolve("granted");
  assert.equal((await permission).status, "disposed");
  assert.equal(instances.length, 0);
  assert.deepEqual(errors, []);
});

test("hosts without close events cannot cause unbounded retention", () => {
  const { notifier, instances } = harness();
  for (let i = 0; i < LIMITS.active + 3; i++) notifier.notify({ title: `Task ${i}` });
  assert.equal(LIMITS.active, 32);
  for (const notification of instances.slice(0, 3)) {
    assert.equal(notification.closes, 1);
    assertReleased(notification);
  }
  assert.equal(instances.at(-1).closes, 0);
  notifier.dispose();
  for (const notification of instances) {
    assert.equal(notification.closes, 1);
    assertReleased(notification);
  }
});

test("close failures cannot prevent disposal of remaining notifications", () => {
  const { notifier, instances, errors } = harness({ closeError: new Error("host cannot close") });
  const first = notifier.notify({ title: "One" });
  first.close();
  assert.equal(errors.length, 1);
  notifier.notify({ title: "Two" });
  notifier.notify({ title: "Three" });
  assert.doesNotThrow(() => notifier.dispose());
  for (const notification of instances) {
    assert.equal(notification.closes, 1);
    assertReleased(notification);
  }
});

test("input properties that throw or change while being read cannot leak or leave an unmanaged notification", () => {
  const { notifier, instances, errors } = harness();
  const broken = {
    get title() {
      throw new Error("private title");
    },
  };
  assert.equal(notifier.notify(broken).status, "invalid");
  assert.doesNotMatch(errors[0].message, /private title/);
  let reads = 0;
  const one = {
    get onClick() {
      if (++reads > 1) throw Error("read twice");
      return () => {};
    },
  };
  assert.equal(notifier.notify(one).status, "submitted");
  assert.equal(reads, 1);
  notifier.dispose();
  assert.equal(instances[0].closes, 1);
});

test("an owner disposed while the host constructs a notification releases it immediately", () => {
  let closed = 0;
  class Notification {
    static permission = "granted";
    constructor() {
      notifier.dispose();
    }
    close() {
      closed++;
    }
  }
  const notifier = createNotifier({ Notification });
  assert.equal(notifier.notify().status, "disposed");
  assert.equal(closed, 1);
});

test("a permission getter that disposes the owner cannot open a prompt", async () => {
  const { notifier, Notification } = harness();
  Object.defineProperty(Notification, "permission", {
    get() {
      notifier.dispose();
      return "default";
    },
  });
  assert.equal((await notifier.requestPermission()).status, "disposed");
  assert.equal(Notification.requests, 0);
});
