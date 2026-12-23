import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fsPromises, { mkdtemp, writeFile, readFile, rm, mkdir, symlink, open, realpath, rename } from "node:fs/promises";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { IDENTITY } from "../../src/identity.ts";
import {
  isPublicAddress,
  rasterData,
  readLocalImage,
  assertLocalDescriptor,
  assertExactLocalDescriptor,
  readRemoteImage,
  loadImages,
} from "../../src/pictures/assets.ts";

const png = await readFile(new URL("../../assets/demo.png", import.meta.url));
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "pi-image-test-"));
  await mkdir(join(root, "project"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, cwd: join(root, "project") };
}

async function fakeHttps(responses, run) {
  const original = https.get;
  const calls = [];
  const fake = (url, options, callback) => {
    calls.push({ url: url.href, options });
    const request = new EventEmitter();
    request.destroy = (error) => {
      if (error) request.emit("error", error);
    };
    queueMicrotask(() => {
      const spec = responses.shift();
      assert.ok(spec, "Unexpected request");
      const response = new EventEmitter();
      response.statusCode = spec.status ?? 200;
      response.headers = spec.headers ?? {};
      let destroyed = false;
      response.destroy = () => {
        destroyed = true;
      };
      callback(response);
      if (!destroyed) {
        for (const part of spec.parts ?? [png]) response.emit("data", part);
        response.emit("end");
      }
    });
    return request;
  };
  https.get = fake;
  syncBuiltinESMExports();
  try {
    assert.equal((await import("node:https")).get, fake, "The test must never use a real network transport");
    await run(calls);
  } finally {
    https.get = original;
    syncBuiltinESMExports();
  }
}

test("public-address policy excludes loopback, LAN, link-local, CGNAT, multicast, and tunneled private IPv6", () => {
  for (const ip of [
    "127.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "198.18.0.1",
    "192.0.2.1",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "fe80::1",
    "fc00::1",
    "::ffff:127.0.0.1",
    "2002:7f00:1::",
    "2001:db8::1",
    "not-an-address",
  ])
    assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("only bounded raster bytes become image data; SVG and HTML are never interpreted", () => {
  assert.match(rasterData(png), /^data:image\/png;base64,/);
  assert.throws(() => rasterData(Buffer.from('<svg onload="alert(1)"></svg>')), /Unsupported/);
  assert.throws(() => rasterData(Buffer.from("<html>not an image</html>")), /Unsupported/);
  assert.throws(() => rasterData(Buffer.alloc(8 * 1024 * 1024 + 1)), /limit/);
});

test("unsupported platforms and network file references reject before any filesystem access", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const saved = { realpath: fsPromises.realpath, open: fsPromises.open };
  const calls = [];
  const unexpected = async (...args) => {
    calls.push(args);
    throw new Error("Unexpected filesystem access");
  };
  fsPromises.realpath = fsPromises.open = unexpected;
  syncBuiltinESMExports();
  try {
    assert.equal(realpath, unexpected);
    assert.equal(open, unexpected);
    for (const name of ["win32", "freebsd"]) {
      Object.defineProperty(process, "platform", { ...platform, value: name });
      for (const href of [
        "local.png",
        "file://server.invalid/share/image.png",
        "file:///C:/image.png",
        "file:////server.invalid/share/image.png",
        "//server.invalid/share/image.png",
        String.raw`\\server.invalid\share\image.png`,
        "%5C%5Cserver.invalid%5Cshare%5Cimage.png",
      ]) {
        await assert.rejects(readLocalImage(href, "/synthetic"), /only supported on macOS and Linux/);
        assert.equal((await loadImages([href], { cwd: "/synthetic" })).size, 0);
      }
      const embedded = rasterData(png);
      assert.equal((await loadImages([embedded], { cwd: "/synthetic" })).get(embedded), embedded);
    }
    for (const name of ["darwin", "linux"]) {
      Object.defineProperty(process, "platform", { ...platform, value: name });
      for (const href of [
        "file://server.invalid/share/image.png",
        "file:////server.invalid/share/image.png",
        "//server.invalid/share/image.png",
        String.raw`\\server.invalid\share\image.png`,
        "%2F%2Fserver.invalid/share/image.png",
        "%5C%5Cserver.invalid%5Cshare%5Cimage.png",
      ]) {
        await assert.rejects(readLocalImage(href, "/synthetic"), /host|Network image paths/i);
      }
    }
    assert.equal(calls.length, 0, "Reject without resolving or opening even the working directory");
  } finally {
    Object.defineProperty(process, "platform", platform);
    Object.assign(fsPromises, saved);
    syncBuiltinESMExports();
  }
});

test("local images are verified through their descriptor and confined to the working directory", async (t) => {
  const { root, cwd } = await fixture(t);
  await writeFile(join(cwd, "sample image.png"), png);
  await writeFile(join(root, "outside.png"), png);
  await symlink(join(root, "outside.png"), join(cwd, "link.png"));
  assert.equal(await readLocalImage("sample%20image.png", cwd), rasterData(png));
  await assert.rejects(readLocalImage("../outside.png", cwd), /outside/);
  await assert.rejects(readLocalImage("link.png", cwd), /outside/);
  await assert.rejects(readLocalImage("https://example.test/p.png", cwd), /Not a local/);
});

test("opened-descriptor validation rejects an ancestor symlink substitution even after the path is restored", async (t) => {
  const { root, cwd } = await fixture(t);
  await mkdir(join(cwd, "images"));
  await mkdir(join(root, "outside"));
  await writeFile(join(cwd, "images/p.png"), png);
  await writeFile(join(root, "outside/p.png"), png);
  const candidate = await realpath(join(cwd, "images/p.png"));
  await rename(join(cwd, "images"), join(cwd, "saved"));
  await symlink(join(root, "outside"), join(cwd, "images"));
  const descriptor = await open(candidate, "r");
  try {
    await rm(join(cwd, "images"));
    await rename(join(cwd, "saved"), join(cwd, "images"));
    await assert.rejects(assertLocalDescriptor(descriptor, await realpath(cwd)), /outside/);
  } finally {
    await descriptor.close();
  }
});

test("exact descriptor authorization accepts only the canonical file, never a directory or sibling", async (t) => {
  const { root, cwd } = await fixture(t);
  await writeFile(join(root, "outside.png"), png);
  await writeFile(join(root, "sibling.png"), png);
  const target = await realpath(join(root, "outside.png"));
  const descriptor = await open(target, "r");
  try {
    await assertExactLocalDescriptor(descriptor, target);
    await assert.rejects(assertExactLocalDescriptor(descriptor, await realpath(root)), /exact authorized file/);
    await assert.rejects(
      assertExactLocalDescriptor(descriptor, await realpath(join(root, "sibling.png"))),
      /exact authorized file/,
    );
    await assert.rejects(assertLocalDescriptor(descriptor, await realpath(cwd)), /outside/);
    await assert.rejects(readLocalImage("../outside.png", cwd), /outside/);
  } finally {
    await descriptor.close();
  }
});

test("exact descriptor verification rejects an ancestor substitution restored after opening", async (t) => {
  const { root, cwd } = await fixture(t);
  await mkdir(join(cwd, "images"));
  await mkdir(join(root, "outside"));
  await writeFile(join(cwd, "images/p.png"), png);
  await writeFile(join(root, "outside/p.png"), png);
  const target = await realpath(join(cwd, "images/p.png"));
  await rename(join(cwd, "images"), join(cwd, "saved"));
  await symlink(join(root, "outside"), join(cwd, "images"));
  const descriptor = await open(target, "r");
  try {
    await rm(join(cwd, "images"));
    await rename(join(cwd, "saved"), join(cwd, "images"));
    await assert.rejects(assertExactLocalDescriptor(descriptor, target), /exact authorized file/);
  } finally {
    await descriptor.close();
  }
});

test(
  "a local FIFO cannot block image loading or occupy a filesystem worker indefinitely",
  { timeout: 3000 },
  async (t) => {
    const { cwd } = await fixture(t);
    execFileSync("mkfifo", [join(cwd, "pipe.png")]);
    await assert.rejects(readLocalImage("pipe.png", cwd), /no file/);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(readLocalImage("pipe.png", cwd, controller.signal), { name: "AbortError" });
  },
);

test("remote images are opt-in; embedded images work without any network transport", async (t) => {
  const { cwd } = await fixture(t);
  const embedded = rasterData(png);
  await fakeHttps([], async (calls) => {
    const result = await loadImages(["https://example.test/private.png", embedded], { cwd });
    assert.equal(result.size, 1);
    assert.equal(result.get(embedded), embedded);
    assert.equal(calls.length, 0);
  });
});

test("remote images reject unsafe schemes, credentials, custom ports, and private addresses before requests", async () => {
  await fakeHttps([], async (calls) => {
    for (const href of [
      "http://8.8.8.8/a.png",
      "file:///tmp/a.png",
      "https://u:p@8.8.8.8/a.png",
      "https://8.8.8.8:8443/a.png",
      "https://127.0.0.1/a.png",
      "https://169.254.169.254/a.png",
      "https://[::1]/a.png",
    ]) {
      await assert.rejects(readRemoteImage(href));
    }
    assert.equal(calls.length, 0);
  });
});

test("approved public requests pin DNS and omit credentials, cookies, and referrers", async () => {
  await fakeHttps([{}], async (calls) => {
    assert.equal(await readRemoteImage("https://8.8.8.8/image.png"), rasterData(png));
    assert.equal(calls.length, 1);
    const options = calls[0].options;
    options.lookup("ignored", {}, (error, address, family) => {
      assert.equal(error, null);
      assert.equal(address, "8.8.8.8");
      assert.equal(family, 4);
    });
    assert.equal(options.agent, false);
    for (const name of ["authorization", "cookie", "referer"]) assert.equal(options.headers[name], undefined);
    assert.equal(options.headers["user-agent"], `Pi-Rich-Content/${IDENTITY.version}`);
  });
});

test("malformed redirects reject safely rather than throwing out of the response callback", async () => {
  await fakeHttps([{ status: 302, headers: { location: "https://[" } }], async () => {
    await assert.rejects(readRemoteImage("https://8.8.8.8/a.png"), /Invalid image redirect/);
  });
});

test("redirect destinations are revalidated, and private destinations are never contacted", async () => {
  await fakeHttps([{ status: 302, headers: { location: "https://127.0.0.1/private" } }], async (calls) => {
    await assert.rejects(readRemoteImage("https://8.8.8.8/a.png"), /Private/);
    assert.equal(calls.length, 1);
  });
});

test("response size limits apply both to declared and streamed bytes", async () => {
  await fakeHttps([{ headers: { "content-length": String(9 * 1024 * 1024) } }], async () => {
    await assert.rejects(readRemoteImage("https://8.8.8.8/a.png"), /rejected/);
  });
  await fakeHttps([{ parts: [Buffer.alloc(8 * 1024 * 1024 + 1)] }], async () => {
    await assert.rejects(readRemoteImage("https://8.8.8.8/a.png"), /limit/);
  });
});

test("cancellation prevents any remote request from starting", async () => {
  const controller = new AbortController();
  controller.abort();
  await fakeHttps([], async (calls) => {
    await assert.rejects(readRemoteImage("https://8.8.8.8/a.png", 0, controller.signal), { name: "AbortError" });
    assert.equal(calls.length, 0);
  });
});
