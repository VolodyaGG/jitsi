const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require(process.env.WATCH_OVERLAY_PLAYWRIGHT || "playwright");

const extension = path.dirname(__dirname);

const jitsiPage = "<iframe id='conference-frame'></iframe><div id='conference'></div><script>"
  + "const frame = document.querySelector('iframe'); frame.src = '/test-conference'; "
  + "document.querySelector('#conference').append(frame);</script>";
const jitsiConference = `
  <div id="participant_abc1" class="videocontainer">
    <span class="displayname">Камера</span><video autoplay muted playsinline></video>
  </div>
  <div id="participant_abc2" class="videocontainer">
    <span class="displayname">Аватар</span>
  </div>
  <script>
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#008b37';
    ctx.fillRect(0, 0, 64, 64);
    window.testStream = canvas.captureStream(12);
    document.querySelector('video').srcObject = testStream;
    setInterval(() => ctx.fillRect(0, 0, 64, 64), 100);
  </script>
`;
const gowoPage = `
  <style>
    body{background:#ff6767}
    iframe{width:640px;height:340px}
    .player-area:fullscreen iframe{width:100%;height:100%}
  </style>
  <main>Тестовая страница Gowo</main>
  <div class="player-area">
    <iframe id="player" src="https://player.example/test" allowfullscreen></iframe>
  </div>
`;
const playerPage = `
  <style>html,html:fullscreen {background:#16464a}</style>
  <button onclick="document.documentElement.requestFullscreen()">Во весь экран</button>
`;
const embeddedMeeting = `
  <button id="devices">Проверить камеру и микрофон</button>
  <script>
    document.getElementById("devices").addEventListener("click", async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        document.body.dataset.devices = stream.getTracks().map(track => track.kind).sort().join(",");
        stream.getTracks().forEach(track => track.stop());
      } catch (error) {
        document.body.dataset.devices = error.name;
      }
    });
  </script>
`;

async function shadowRoot(cdp, tag = "JITSI-GOWO-GRID") {
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  function findHost(node) {
    if (node.nodeName === tag) return node;
    for (const child of node.children || []) {
      const match = findHost(child);
      if (match) return match;
    }
  }
  return findHost(root)?.shadowRoots?.[0];
}

async function readGrid(cdp) {
  const shadow = await shadowRoot(cdp);
  if (!shadow) return null;
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", {
    nodeId: shadow.nodeId, selector: ".tile",
  });
  const result = await Promise.all(nodeIds.map(async nodeId => {
    const { object } = await cdp.send("DOM.resolveNode", { nodeId });
    const details = await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: `function () {
        const video = this.querySelector("video");
        return { name: this.querySelector(".name").textContent, avatar: !this.querySelector(".avatar").hidden,
          video: !video.hidden && video.videoWidth > 0 };
      }`,
      returnByValue: true,
    });
    return details.result.value;
  }));
  return result;
}

async function controlCenter(cdp, selector, tag) {
  const shadow = await shadowRoot(cdp, tag);
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: shadow.nodeId, selector });
  const { model } = await cdp.send("DOM.getBoxModel", { nodeId });
  return { x: (model.content[0] + model.content[4]) / 2, y: (model.content[1] + model.content[5]) / 2 };
}

async function until(read, ok) {
  for (let attempt = 0; attempt < 36; attempt++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 350));
  }
  return read();
}

test("shares a camera and an avatar locally in a transparent overlay", { timeout: 50000 }, async t => {
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: [
      `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    ],
  });
  t.after(() => context.close());
  await context.route("https://meet.yaposo.su/**", route => {
    const url = new URL(route.request().url());
    const body = url.pathname === "/test-conference" ? jitsiConference
      : url.pathname === "/test" ? embeddedMeeting : jitsiPage;
    return route.fulfill({ contentType: "text/html; charset=utf-8", body });
  });
  await context.route("https://gowo.io/**", route => route.fulfill({
    contentType: "text/html; charset=utf-8", body: gowoPage,
  }));
  await context.route("https://player.example/**", route => route.fulfill({
    contentType: "text/html; charset=utf-8", body: playerPage,
  }));

  const meeting = await context.newPage();
  const gowo = await context.newPage();
  const jitsiUrl = "https://meet.yaposo.su/r/test";
  const gowoUrl = "https://gowo.io/test";
  await meeting.goto(jitsiUrl);
  await gowo.goto(gowoUrl);
  await meeting.frameLocator("#conference iframe").locator("video").waitFor();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const started = await worker.evaluate(async ({ jitsiUrl, gowoUrl }) => {
    const [source] = await chrome.tabs.query({ url: jitsiUrl });
    const [destination] = await chrome.tabs.query({ url: gowoUrl });
    return activate(source.id, destination.id);
  }, { jitsiUrl, gowoUrl });
  assert.deepEqual(started, { enabled: true });

  const overlay = gowo.locator("jitsi-gowo-grid");
  await overlay.waitFor();
  const surface = await overlay.evaluate(element => ({
    background: getComputedStyle(element).backgroundColor, pointer: getComputedStyle(element).pointerEvents,
    closed: element.shadowRoot === null,
  }));
  assert.deepEqual(surface, { background: "rgba(0, 0, 0, 0)", pointer: "none", closed: true });

  const cdp = await context.newCDPSession(gowo);
  const tiles = await until(() => readGrid(cdp), value => value?.some(tile => tile.video));
  assert.deepEqual(tiles, [
    { name: "Камера", avatar: false, video: true },
    { name: "Аватар", avatar: true, video: false },
  ]);

  const startWidth = (await overlay.boundingBox()).width;
  const enterFullscreen = await controlCenter(cdp, ".fullscreen");
  await gowo.mouse.click(enterFullscreen.x, enterFullscreen.y);
  await gowo.waitForFunction(() => document.fullscreenElement?.classList.contains("player-area")
    && document.querySelector("jitsi-gowo-grid")?.parentElement === document.fullscreenElement);
  const plus = await controlCenter(cdp, ".larger");
  assert.equal(await gowo.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.localName, plus),
    "jitsi-gowo-grid");
  await gowo.mouse.click(plus.x, plus.y);
  const enlarged = (await overlay.boundingBox()).width;
  assert.ok(enlarged > startWidth, "the plus button enlarges tiles over the cross-origin player");
  const minus = await controlCenter(cdp, ".smaller");
  await gowo.mouse.click(minus.x, minus.y);
  assert.equal((await overlay.boundingBox()).width, startWidth);
  const exitFullscreen = await controlCenter(cdp, ".fullscreen");
  await gowo.mouse.click(exitFullscreen.x, exitFullscreen.y);
  await gowo.waitForFunction(() => !document.fullscreenElement
    && document.querySelector("jitsi-gowo-grid")?.parentElement === document.documentElement);

  await meeting.frameLocator("#conference iframe").locator("#participant_abc1").evaluate(element => {
    element.querySelector("video").srcObject = null;
  });
  const fallback = await until(() => readGrid(cdp), value => value?.length === 2 && value.every(tile => tile.avatar));
  assert.deepEqual(fallback, [
    { name: "Камера", avatar: true, video: false },
    { name: "Аватар", avatar: true, video: false },
  ]);

  await meeting.close();
  await overlay.waitFor({ state: "detached" });

  const joined = await worker.evaluate(async ({ jitsiUrl, gowoUrl }) => {
    const [destination] = await chrome.tabs.query({ url: gowoUrl });
    const invalid = await openCall(destination.id, "https://example.test/r/test");
    const opened = await openCall(destination.id, jitsiUrl);
    return { rejectedForeignOrigin: Boolean(invalid.error), ...opened };
  }, { jitsiUrl, gowoUrl });
  assert.deepEqual(joined, { rejectedForeignOrigin: true, opened: true });
  const call = gowo.locator("jitsi-gowo-call");
  await call.waitFor();
  assert.equal(gowo.url(), gowoUrl);
  const frame = await until(() => gowo.frames().find(item => item.url().startsWith("https://meet.yaposo.su/test#")), Boolean);
  assert.ok(frame, "the native Jitsi page loads from the separate Jitsi origin");
  await frame.locator("#devices").click();
  await frame.waitForFunction(() => document.body.dataset.devices);
  assert.equal(await frame.locator("body").getAttribute("data-devices"), "audio,video");

  const toggle = await controlCenter(cdp, ".toggle", "JITSI-GOWO-CALL");
  await gowo.mouse.click(toggle.x, toggle.y);
  assert.equal(await call.getAttribute("data-collapsed"), "");
  assert.ok(gowo.frames().includes(frame), "minimizing keeps the conference frame loaded");
  const close = await controlCenter(cdp, ".close", "JITSI-GOWO-CALL");
  await gowo.mouse.click(close.x, close.y);
  await call.waitFor({ state: "detached" });
  assert.ok(frame.isDetached(), "closing tears down the conference iframe");
});
