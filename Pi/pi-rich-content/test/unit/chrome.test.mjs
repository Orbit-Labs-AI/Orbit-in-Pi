import assert from "node:assert/strict";
import { test } from "node:test";
import { setEnv } from "../../../../scripts/pi/testkit/files.mjs";
import { chromeArguments, proxiesOfMac } from "../../src/browser/chrome.ts";
import { discoverBrowser } from "../../src/host/browser-path.mjs";

test("a relative PI_RICH_CONTENT_BROWSER is refused instead of searching PATH", async (t) => {
  setEnv(t, { PI_RICH_CONTENT_BROWSER: "relative/chrome" });
  await assert.rejects(discoverBrowser(), /absolute path/);
});

const report = (lines) =>
  `<dictionary> {\n  ExceptionsList : <array> {\n    0 : 192.168.0.0/16\n    1 : localhost\n  }\n${lines.map((line) => `  ${line}`).join("\n")}\n}\n`;
const rules = (hosts, proxies) =>
  chromeArguments("/profile", { scale: 2, hosts }, proxies)
    .find((argument) => argument.startsWith("--host-resolver-rules="))
    ?.split("=")[1];

test("the proxies of macOS are those that are turned on, and unknown when a script picks them", () => {
  assert.deepEqual(proxiesOfMac(report(["FTPPassive : 1"])), []);
  assert.deepEqual(
    proxiesOfMac(
      report([
        "HTTPEnable : 1",
        "HTTPPort : 7890",
        "HTTPProxy : 127.0.0.1",
        "HTTPSEnable : 1",
        "HTTPSPort : 7890",
        "HTTPSProxy : proxy.example",
        "SOCKSEnable : 0",
        "SOCKSProxy : old.example",
      ]),
    ),
    ["127.0.0.1", "proxy.example"],
  );
  assert.equal(
    proxiesOfMac(
      report(["HTTPEnable : 0", "ProxyAutoConfigEnable : 1", "ProxyAutoConfigURLString : http://wpad/proxy.pac"]),
    ),
    undefined,
  );
});

test("only the viewer's separate window opts out of headless Chrome, without exposing a port", () => {
  for (const window of [true, false]) {
    const args = chromeArguments("/profile", { scale: 1, hosts: [], window }, []);
    assert.equal(args.includes("--headless=new"), !window);
    assert.equal(
      args.some((arg) => arg.startsWith("--force-device-scale-factor=")),
      !window,
      "a native window keeps the real display scale",
    );
    assert.ok(args.includes("--remote-debugging-pipe"));
    assert.ok(!args.some((flag) => flag.includes("remote-debugging-port")));
  }
});

test("Chrome resolves the hosts of libraries and its proxies, and nothing else", () => {
  assert.equal(rules([], []), "MAP * ~NOTFOUND");
  assert.equal(rules(["cdn.example"], []), "MAP * ~NOTFOUND , EXCLUDE cdn.example");
  assert.equal(
    rules(["cdn.example"], ["127.0.0.1", "127.0.0.1"]),
    "MAP * ~NOTFOUND , EXCLUDE cdn.example , EXCLUDE 127.0.0.1",
  );
  assert.equal(rules(["cdn.example"], undefined), undefined, "a proxy that cannot be named must stay reachable");
  assert.ok(chromeArguments("/profile", { scale: 2, hosts: [] }, []).includes("--proxy-server=direct://"));
  assert.ok(
    !chromeArguments("/profile", { scale: 2, hosts: ["cdn.example"] }, []).some(
      (argument) => argument.includes("sandbox") || argument.startsWith("--proxy-server"),
    ),
  );
});
