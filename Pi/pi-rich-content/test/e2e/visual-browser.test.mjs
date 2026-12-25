import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { stat, access } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { mermaidBundle } from "../../src/files/packages.ts";
import { DENIED_PERMISSIONS, discoverBrowser } from "../../src/host/browser-path.mjs";
import { DrawingPage } from "../../src/pictures/drawing-page.mjs";
import { VisualBrowser, BROWSER_LIMITS, safeMermaidSource } from "../../src/pictures/visual-browser.mjs";
import { VisualCache } from "../../src/pictures/visual-cache.ts";
import { cameraGeometry } from "../../src/pictures/visual-geometry.mjs";
import { diagrams, request, uri, webp, pixelsOfFrame } from "../support/visual-fixtures.mjs";

const executable = await discoverBrowser().catch(() => undefined);
const host = {};

test("an installed Chrome or Chromium is available to the browser lane", () => {
  assert.ok(
    executable,
    "Install Chrome or Chromium: the e2e lane renders Mermaid and WebP in a real, sandboxed browser.",
  );
});
async function until(predicate, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (!(await predicate())) {
    assert.ok(Date.now() < end, "Browser operation exceeded the test deadline.");
    await delay(10);
  }
}
const absent = (path) =>
  access(path).then(
    () => false,
    () => true,
  );
async function processStopped(pid) {
  try {
    const { stdout } = await promisify(execFile)("/bin/ps", ["-p", String(pid), "-o", "stat="], { timeout: 1000 });
    // The worker may be wedged before reaping SIGCHLD. Defunct means the
    // browser has exited, not that another executing Chrome can be signalled.
    return /^\s*Z/.test(stdout);
  } catch (error) {
    if (error.code === 1) return true;
    throw error;
  }
}
function browserFor(t, options = {}) {
  const browser = new VisualBrowser({ executablePath: executable, mermaid: mermaidBundle(), ...options });
  t.after(() => browser.dispose());
  return browser;
}
function checkFrame(frame, input) {
  assert.equal(frame.widthPx, input.widthPx);
  assert.equal(frame.heightPx, input.heightPx);
  assert.ok(frame.data.length <= 2_666_668);
  assert.ok(frame.widthPx <= 4096 && frame.heightPx <= 4096 && frame.widthPx * frame.heightPx <= 4_000_000);
  assert.deepEqual(
    frame.view,
    cameraGeometry(
      frame.view.naturalWidth,
      frame.view.naturalHeight,
      input.widthPx,
      input.heightPx,
      input.zoom,
      input.centerX,
      input.centerY,
    ),
  );
  assert.ok(frame.thumbnail.widthPx <= 64 && frame.thumbnail.heightPx <= 40);
  assert.ok(frame.thumbnail.pixels.some((v, i) => i % 4 === 3 && v > 0));
}

test(
  "local pinned full Mermaid bundle renders every registered diagram family in Chrome",
  { ...host, timeout: 120_000 },
  async (t) => {
    const browser = browserFor(t);
    assert.equal(browser.status().running, false);
    for (const [id, source] of Object.entries(diagrams)) {
      await t.test(id, async () => {
        const input = request(source);
        checkFrame(await browser.render(input), input);
      });
    }
    const registered = await browser.page.evaluate(() =>
      mermaid.getRegisteredDiagramsMetadata().map((entry) => entry.id),
    );
    assert.deepEqual(Object.keys(diagrams).sort(), registered.filter((id) => !["error", "---"].includes(id)).sort());
    assert.equal(browser.status().starts, 1);
    assert.equal(browser.status().denied, 0);
    assert.ok(browser.status().layouts <= BROWSER_LIMITS.layoutEntries);
    assert.ok(browser.status().layoutBytes <= BROWSER_LIMITS.layoutBytes);
  },
);

test(
  "safe frontmatter/title/config and HTML labels survive, while secure settings cannot be overridden",
  host,
  async (t) => {
    const browser = browserFor(t);
    const source =
      '---\ntitle: Complete title\nconfig:\n  theme: neutral\n  securityLevel: loose\n  maxTextSize: 1\n  maxEdges: 100000\n  secure: []\n  themeCSS: "* { fill: red; }"\n  dompurifyConfig:\n    ADD_TAGS: [script]\n  flowchart:\n    curve: linear\n---\nflowchart LR\nA["<b>Bold</b><br/>Second line"] --> B[Last]';
    const input = request(source);
    checkFrame(await browser.render(input), input);
    const layout = [...browser.layouts.values()][0];
    assert.ok(layout.svg.includes("Complete title"));
    assert.ok(layout.svg.includes("foreignObject"));
    const config = await browser.page.evaluate(() => {
      const c = mermaid.mermaidAPI.getConfig();
      return {
        level: c.securityLevel,
        text: c.maxTextSize,
        edges: c.maxEdges,
        css: c.themeCSS,
        purify: c.dompurifyConfig,
        start: c.startOnLoad,
      };
    });
    assert.deepEqual(config, { level: "strict", text: 64_000, edges: 1000, css: "", purify: {}, start: false });
    const directive = request(
      '%%{init: {"securityLevel":"loose","maxEdges":900000,"maxTextSize":1,"themeCSS":"*{fill:red}","secure":[]}}%%\nflowchart LR\nA --> B',
    );
    checkFrame(await browser.render(directive), directive);
    assert.equal(await browser.page.evaluate(() => mermaid.mermaidAPI.getConfig().securityLevel), "strict");
  },
);

test("wide/tall diagrams fit ALL content at zoom 1; camera zoom rerasterizes cached full SVG", host, async (t) => {
  const browser = browserFor(t);
  for (const direction of ["LR", "TD"]) {
    const source =
      `flowchart ${direction}\nsubgraph Complete\n` +
      Array.from({ length: 29 }, (_, i) => `n${i}["Node ${i}<br/>Second line"] --> n${i + 1}`).join("\n") +
      "\nend\nstyle n0 fill:#ff0000,stroke:#ff0000\nstyle n29 fill:#0000ff,stroke:#0000ff";
    const input = request(source, { widthPx: 480, heightPx: 320 });
    const fitted = await browser.render(input);
    checkFrame(fitted, input);
    assert.ok(direction === "LR" ? fitted.view.naturalWidth > 4096 : fitted.view.naturalHeight > 2000);
    const pixels = pixelsOfFrame(fitted);
    let red = 0,
      blue = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > 180 && pixels[i + 1] < 80 && pixels[i + 2] < 80 && pixels[i + 3] > 100) red++;
      if (pixels[i + 2] > 180 && pixels[i] < 80 && pixels[i + 1] < 80 && pixels[i + 3] > 100) blue++;
    }
    assert.ok(red > 0 && blue > 0, "Both extreme endpoint nodes must be visible in the fitted PNG.");
    const before = browser.status().typesets;
    const zoomedInput = { ...input, zoom: 8, centerX: 0, centerY: 0 };
    const zoomed = await browser.render(zoomedInput);
    checkFrame(zoomed, zoomedInput);
    assert.equal(browser.status().typesets, before);
    assert.equal(zoomed.view.naturalWidth, fitted.view.naturalWidth);
    assert.equal(zoomed.view.naturalHeight, fitted.view.naturalHeight);
    assert.equal(zoomed.view.scale, fitted.view.scale * 8);
    assert.notEqual(zoomed.data, fitted.data);
    const cssBounds = await browser.page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert.deepEqual(cssBounds, { width: 480, height: 320 });
  }
  assert.equal(browser.status().hits, 2);
});

test("active content/resources are denied without starting a browser", () => {
  for (const source of [
    'flowchart LR\nA["<script>alert(1)</script>"]',
    'flowchart LR\nA["<img src=https://example.invalid/x>"]',
    "flowchart LR\nA --> B\nclick A callback",
    'flowchart LR\nA --> B\nclick A "https://example.invalid/x"',
    'flowchart LR\nA@{ shape: image, img: "https://example.invalid/x" }',
    "flowchart LR\nA --> B\nclassDef x fill:url(https://example.invalid/x)",
    'flowchart LR\nA["<span onclick=alert(1)>X</span>"]',
    'flowchart LR\nA["<iframe src=file:///missing>"]',
    'flowchart LR\nA["blob:opaque"]',
  ])
    assert.throws(() => safeMermaidSource(source), { message: "Visual could not be rendered safely." });
});

test(
  "CSP, interception and pipe isolation deny network/file/blob/inline script/navigation/download capabilities",
  host,
  async (t) => {
    const browser = browserFor(t);
    await browser.render(request('flowchart LR\nA["https://example.invalid is only text"] --> B'));
    assert.ok(browser.child.spawnargs.includes("--headless=new"));
    assert.ok(browser.child.spawnargs.includes("--remote-debugging-pipe"));
    assert.ok(
      !browser.child.spawnargs.some((arg) => /no-sandbox|disable-setuid-sandbox|remote-debugging-port/.test(arg)),
    );
    assert.ok(browser.child.spawnargs.includes("--disable-extensions"));
    const blocked = await browser.page.evaluate(async () => {
      globalThis.visualProbe = 0;
      const script = document.createElement("script");
      script.textContent = "globalThis.visualProbe=1";
      document.body.append(script);
      const inlineBlocked = globalThis.visualProbe === 0;
      const results = [];
      const blob = URL.createObjectURL(new Blob(["synthetic"]));
      try {
        for (const url of [
          "https://example.invalid/blocked",
          "http://127.0.0.1:9/blocked",
          "file:///nonexistent-visual-fixture",
          blob,
        ]) {
          results.push(
            await fetch(url).then(
              () => false,
              () => true,
            ),
          );
        }
      } finally {
        URL.revokeObjectURL(blob);
        script.remove();
      }
      return { inlineBlocked, results };
    });
    assert.deepEqual(blocked, { inlineBlocked: true, results: [true, true, true, true] });
    const result = await browser.page.call("Page.navigate", { url: "https://example.invalid/blocked" });
    assert.match(result.errorText, /ERR_BLOCKED_BY_CLIENT/);
  },
);

/** Each descriptor's state as the page's Permissions API reports it. */
function permissionStates(page) {
  return page.evaluate(
    (descriptors) =>
      Promise.all(
        descriptors.map((descriptor) =>
          navigator.permissions.query(descriptor).then(
            (status) => status.state,
            (error) => error.name,
          ),
        ),
      ),
    DENIED_PERMISSIONS,
  );
}

test(
  "the browser context denies every permission, on the diagram page and on any origin a page could reach",
  host,
  async (t) => {
    const browser = browserFor(t);
    await browser.render(request("flowchart LR\nA --> B"));
    const chrome = browser.browser;
    const { browserContextIds } = await chrome.call("Target.getBrowserContexts");
    assert.equal(browserContextIds.length, 1);
    const target = await chrome.openTarget({ browserContextId: browserContextIds[0] });
    const probe = new DrawingPage(chrome, target);
    let loaded = false;
    chrome.listen(target.sessionId, (method, params) => {
      if (method === "Fetch.requestPaused")
        void probe.call("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          body: Buffer.from("<!doctype html><title>probe</title>").toString("base64"),
        });
      if (method === "Page.loadEventFired") loaded = true;
    });
    await probe.call("Fetch.enable");
    await probe.call("Page.enable");
    await probe.call("Page.navigate", { url: "http://127.0.0.1:9/" });
    await until(() => loaded, 3000);
    await probe.prepare();
    assert.equal(
      await probe.evaluate(() => isSecureContext),
      true,
      "a loopback origin is a secure context, where permissions apply",
    );
    for (const [page, where] of [
      [browser.page, "diagram page"],
      [probe, "loopback page"],
    ]) {
      const states = await permissionStates(page);
      DENIED_PERMISSIONS.forEach((descriptor, index) => {
        // A top-level document always reports storage-access as prompt; it must never be granted.
        const expected = descriptor.name === "storage-access" ? "prompt" : "denied";
        assert.equal(states[index], expected, `${descriptor.name} on the ${where}`);
      });
    }
  },
);

test("invalid syntax, source/edge/resource limits fail safely and close the browser", host, async (t) => {
  const browser = browserFor(t);
  await assert.rejects(browser.render(request("x".repeat(64_001))));
  assert.equal(browser.status().starts, 0);
  await assert.rejects(browser.render(request("not-a-registered-diagram")));
  assert.equal(browser.status().running, false);
  const edges = "flowchart LR\n" + Array.from({ length: 1001 }, (_, i) => `A --> N${i}`).join("\n");
  await assert.rejects(browser.render(request(edges)));
  assert.equal(browser.status().running, false);
  assert.equal(browser.status().layouts, 0);
  checkFrame(await browser.render(request(diagrams.sequence)), request(diagrams.sequence));
});

test("static WebP uses only validated in-memory bytes and the original camera", host, async (t) => {
  const browser = browserFor(t);
  const input = request(uri(webp, "webp"), { kind: "image", zoom: 4, centerX: 0.9, centerY: 0.1 });
  const frame = await browser.render(input);
  checkFrame(frame, input);
  assert.equal(frame.view.naturalWidth, 1);
  assert.equal(frame.view.naturalHeight, 1);
  assert.equal(browser.status().denied, 0);
  assert.equal(await browser.page.evaluate(() => typeof globalThis.mermaid), "undefined");
  const diagram = request(diagrams.pie);
  checkFrame(await browser.render(diagram), diagram);
  assert.equal(browser.status().starts, 1);
});

test("missing browser and relative override fail without a process or private profile", async (t) => {
  await assert.rejects(discoverBrowser("chrome"));
  await assert.rejects(discoverBrowser("/nonexistent-rich-visual-browser"));
  const browser = browserFor(t, { executablePath: "/nonexistent-rich-visual-browser" });
  await assert.rejects(browser.render(request(diagrams.pie)));
  assert.equal(browser.status().starts, 0);
  assert.equal(browser.profile, undefined);
});

test("launch deadline closes the owned process and removes mode-0700 private profile", host, async (t) => {
  let owner;
  const browser = browserFor(t, {
    launchMs: 300,
    onBrowser: (info) => {
      owner = info;
      return new Promise(() => {});
    },
  });
  const rendering = browser.render(request(diagrams.pie));
  await until(() => owner);
  assert.equal((await stat(owner.profile)).mode & 0o777, 0o700);
  await assert.rejects(rendering);
  assert.ok(await absent(owner.profile));
  assert.throws(() => process.kill(owner.pid, 0));
});

test("per-render deadline closes a stalled renderer and rejects late layout results", host, async (t) => {
  const browser = browserFor(t);
  await browser.render(request(diagrams.pie));
  const profile = browser.profile,
    pid = browser.child.pid;
  await browser.page.evaluate(() => {
    mermaid.render = () => new Promise(() => {});
  });
  browser.renderMs = 100;
  await assert.rejects(browser.render(request(diagrams.sequence)));
  assert.ok(await processStopped(pid));
  assert.ok(await absent(profile));
  assert.equal(browser.status().busy, false);
  assert.equal(browser.status().running, false);
  assert.equal(browser.status().layouts, 1, "A timed-out layout is not cached.");
  browser.renderMs = 15_000;
  checkFrame(await browser.render(request(diagrams.sequence)), request(diagrams.sequence));
});

test("idle, explicit shutdown and browser crash all clean up private profiles", host, async (t) => {
  const browser = browserFor(t, { idleMs: 100 });
  await browser.render(request(diagrams.pie));
  const idleProfile = browser.profile;
  await until(() => absent(idleProfile));
  assert.equal(browser.status().running, false);
  await browser.render(request(diagrams.pie));
  const crashProfile = browser.profile;
  browser.child.kill("SIGKILL");
  await until(() => absent(crashProfile));
  await browser.render(request(diagrams.pie));
  const shutdownProfile = browser.profile;
  await browser.dispose();
  assert.ok(await absent(shutdownProfile));
  assert.equal(browser.status().layouts, 0);
  await assert.rejects(browser.render(request(diagrams.pie)));
});

test(
  "real worker retires browser before termination; parent watchdog preserves a different Chrome",
  { ...host, timeout: 30_000 },
  async (t) => {
    const unrelated = browserFor(t);
    await unrelated.render(request(diagrams.pie));
    const unrelatedPid = unrelated.child.pid;
    const cache = new VisualCache({
      onChange() {},
      renderMs: 5000,
      shutdownMs: 50,
      createWorker: () =>
        new Worker(new URL("../support/visual-fixtures.mjs", import.meta.url), {
          workerData: { visualHangFixture: true, mermaid: mermaidBundle() },
          stdout: true,
          stderr: true,
        }),
    });
    t.after(() => cache.dispose());
    const input = request(diagrams.sequence);
    cache.get(input);
    await until(() => cache.status().pending === 0);
    assert.equal(cache.get(input).state, "ready");
    const { pid, profile } = cache.record.owner;
    assert.notEqual(pid, unrelatedPid);
    cache.renderMs = 100;
    cache.get({ ...input, zoom: 2 });
    await until(() => cache.status().timeouts === 1 && !cache.status().retiring);
    assert.ok(await processStopped(pid), "The watchdog-owned browser is no longer executing.");
    assert.ok(await absent(profile));
    assert.doesNotThrow(() => process.kill(unrelatedPid, 0));
    checkFrame(await unrelated.render(request(diagrams.pie)), request(diagrams.pie));
    await cache.dispose();
  },
);

test("actual production worker Mermaid completion and dispose remove its browser/profile", host, async (t) => {
  const cache = new VisualCache({ onChange() {} });
  t.after(() => cache.dispose());
  const input = request(diagrams.sequence);
  cache.get(input);
  await until(() => cache.status().pending === 0);
  const ready = cache.get(input);
  assert.equal(ready.state, "ready");
  const { pid, profile } = cache.record.owner;
  checkFrame(ready.frame, input);
  await cache.dispose();
  assert.throws(() => process.kill(pid, 0));
  assert.ok(await absent(profile));
  assert.equal(cache.status().worker, false);
});
