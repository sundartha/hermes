import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

const CHROME_ENV = "CHROME_BIN";
const PLAYWRIGHT_CACHE = join(homedir(), "Library", "Caches", "ms-playwright");
const LINUX_PLAYWRIGHT_CACHE = join(homedir(), ".cache", "ms-playwright");
const SYSTEM_BROWSERS = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
const SHELL_NAME = "chrome-headless-shell";
const HOST_GROUND = [255, 0, 255];
const HOST_GROUND_TOLERANCE = 60;
const HOST_VIEWPORT_HEIGHT = 1200;
const SETTLED_BINDING = "hermesFrameSettled";
const FRAME_STATE = "hermesFrameState";
const SETTLE_TRIGGER = "hermesFrameSettle";
const LAST_REPORT = "hermesFrameReport";
const HOST_PROTOCOL_VERSION = "2026-01-26";

function findInCache(cache) {
  if (!existsSync(cache)) return null;
  const shells = readdirSync(cache).filter((name) => name.startsWith("chromium_headless_shell-")).sort().reverse();
  for (const shell of shells) {
    const base = join(cache, shell);
    for (const arch of readdirSync(base)) {
      const candidate = join(base, arch, SHELL_NAME);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function findChrome() {
  const fromEnv = process.env[CHROME_ENV];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  return findInCache(PLAYWRIGHT_CACHE) || findInCache(LINUX_PLAYWRIGHT_CACHE) || SYSTEM_BROWSERS.find((path) => existsSync(path)) || null;
}

function hostInitResult(theme) {
  return {
    protocolVersion: HOST_PROTOCOL_VERSION,
    hostInfo: { name: "hermes-testgastgeber", version: "1.0.0" },
    hostCapabilities: {},
    hostContext: theme === undefined ? {} : { theme },
  };
}

function hostPage(widgetHtml, { frameWidth, honorWidth, colorScheme, theme, switchTo }) {
  const source = Buffer.from(widgetHtml).toString("base64");
  const rootStyle = colorScheme ? ` style="color-scheme:${colorScheme}"` : "";
  return `<!doctype html><html${rootStyle}><body style="margin:0;background:rgb(${HOST_GROUND.join(",")})">
<iframe id="f" style="display:block;border:0;width:${frameWidth}px;height:10px"></iframe>
<script>
const frame = document.getElementById("f");
let report = null;
let reports = 0;
let loaded = false;
function consistentReport() {
  if (!loaded || !report) return null;
  const body = frame.contentDocument.body;
  const box = frame.getBoundingClientRect();
  const width = ${honorWidth} ? Math.min(report.width, ${frameWidth}) : ${frameWidth};
  if (body.scrollWidth !== report.width || body.scrollHeight !== report.height) return null;
  if (box.width !== width || box.height !== report.height) return null;
  return reports;
}
window.${FRAME_STATE} = consistentReport;
window.${LAST_REPORT} = () => JSON.stringify(report && { width: report.width, height: report.height });
const initResult = ${JSON.stringify(hostInitResult(theme))};
const switchTo = ${JSON.stringify(switchTo || null)};
function answerInitialize(m) {
  frame.contentWindow.postMessage({ jsonrpc: "2.0", id: m.id, result: initResult }, "*");
  if (!switchTo) return;
  document.documentElement.style.colorScheme = switchTo;
  frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: switchTo } }, "*");
}
async function settleWhenConsistent() {
  if (!loaded || !report) return;
  const seen = reports;
  await frame.contentDocument.fonts.ready;
  if (seen !== reports) return;
  if (consistentReport() !== seen) {
    requestAnimationFrame(settleWhenConsistent);
    return;
  }
  window[${JSON.stringify(SETTLED_BINDING)}](String(seen));
}
window.${SETTLE_TRIGGER} = settleWhenConsistent;
window.addEventListener("message", (event) => {
  const m = event.data;
  if (m && m.method === "ui/initialize" && m.id !== undefined) {
    answerInitialize(m);
    return;
  }
  if (!m || m.method !== "ui/notifications/size-changed" || !(m.params.height > 0)) return;
  frame.style.height = m.params.height + "px";
  if (${honorWidth}) frame.style.width = Math.min(m.params.width, ${frameWidth}) + "px";
  report = m.params;
  reports += 1;
  settleWhenConsistent();
});
frame.addEventListener("load", () => { loaded = true; settleWhenConsistent(); });
frame.srcdoc = new TextDecoder().decode(Uint8Array.from(atob("${source}"), (c) => c.charCodeAt(0)));
</script></body></html>`;
}

function launch(chrome) {
  const profile = mkdtempSync(join(tmpdir(), "hermes-rahmen-"));
  const child = spawn(
    chrome,
    ["--headless", "--no-sandbox", "--disable-gpu", "--enable-unsafe-swiftshader", "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const endpoint = new Promise((resolve, reject) => {
    let log = "";
    child.stderr.on("data", (chunk) => {
      log += chunk;
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(log);
      if (found) {
        resolve(found[1]);
      }
    });
    exited.then(() => reject(new Error("Browser beendet")));
  });
  const stop = async (send) => {
    if (send) send("Browser.close").catch(() => child.kill("SIGKILL"));
    else child.kill("SIGKILL");
    await exited;
    rmSync(profile, { recursive: true, force: true });
  };
  return { endpoint, stop };
}

function connect(url) {
  const socket = new WebSocket(url);
  const pending = new Map();
  const eventWaiters = new Map();
  const unclaimedEvents = new Map();
  let next = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method) {
      const waiting = eventWaiters.get(message.method) || [];
      if (waiting.length > 0) waiting.shift()(message.params);
      else unclaimedEvents.set(message.method, [...(unclaimedEvents.get(message.method) || []), message.params]);
      return;
    }
    const waiting = pending.get(message.id);
    if (!waiting) return;
    pending.delete(message.id);
    if (message.error) waiting.reject(new Error(message.error.message));
    else waiting.resolve(message.result);
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      next += 1;
      pending.set(next, { resolve, reject });
      socket.send(JSON.stringify({ id: next, method, params, sessionId }));
    });
  const nextEvent = (method) =>
    new Promise((resolve) => {
      const unclaimed = unclaimedEvents.get(method) || [];
      if (unclaimed.length > 0) resolve(unclaimed.shift());
      else eventWaiters.set(method, [...(eventWaiters.get(method) || []), resolve]);
    });
  return { opened, send, nextEvent, close: () => socket.close() };
}

async function photographFrame(send, sessionId) {
  const { result } = await send(
    "Runtime.evaluate",
    { expression: "JSON.stringify(document.getElementById('f').getBoundingClientRect())", returnByValue: true },
    sessionId,
  );
  const { width, height } = JSON.parse(result.value);
  const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: 1 } }, sessionId);
  const reported = await send("Runtime.evaluate", { expression: `${LAST_REPORT}()`, returnByValue: true }, sessionId);
  return { width, height, png: Buffer.from(shot.data, "base64"), reported: JSON.parse(reported.result.value) };
}

async function settledPhoto(send, nextEvent, sessionId) {
  for (;;) {
    const settled = await nextEvent("Runtime.bindingCalled");
    const photo = await photographFrame(send, sessionId);
    const { result } = await send("Runtime.evaluate", { expression: `${FRAME_STATE}()`, returnByValue: true }, sessionId);
    if (String(result.value) === settled.payload) return photo;
    await send("Runtime.evaluate", { expression: `${SETTLE_TRIGGER}()` }, sessionId);
  }
}

export async function renderInFrame(chrome, widgetHtml, { width: frameWidth, honorWidth = false, colorScheme, prefersColorScheme, theme, switchTo }) {
  const browser = launch(chrome);
  let client;
  try {
    client = connect(await browser.endpoint);
    await client.opened;
    const { send, nextEvent } = client;
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Emulation.setDeviceMetricsOverride", { width: frameWidth, height: HOST_VIEWPORT_HEIGHT, deviceScaleFactor: 1, mobile: false }, sessionId);
    if (prefersColorScheme) {
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: prefersColorScheme }] }, sessionId);
    }
    await send("Runtime.enable", {}, sessionId);
    await send("Runtime.addBinding", { name: SETTLED_BINDING }, sessionId);
    const page = hostPage(widgetHtml, { frameWidth, honorWidth, colorScheme, theme, switchTo });
    await send("Page.navigate", { url: `data:text/html;base64,${Buffer.from(page).toString("base64")}` }, sessionId);
    return await settledPhoto(send, nextEvent, sessionId);
  } finally {
    await browser.stop(client && client.send);
    if (client) client.close();
  }
}

function paeth(a, b, c) {
  const estimate = a + b - c;
  const distances = [Math.abs(estimate - a), Math.abs(estimate - b), Math.abs(estimate - c)];
  const best = distances.indexOf(Math.min(...distances));
  return [a, b, c][best];
}

export function decodePng(png) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const channels = { 2: 3, 6: 4 }[png[25]];
  const idat = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") idat.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)];
    for (let i = 0; i < stride; i += 1) {
      const value = raw[row * (stride + 1) + 1 + i];
      const left = i >= channels ? pixels[row * stride + i - channels] : 0;
      const up = row > 0 ? pixels[(row - 1) * stride + i] : 0;
      const upLeft = row > 0 && i >= channels ? pixels[(row - 1) * stride + i - channels] : 0;
      const predictor = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter];
      pixels[row * stride + i] = (value + predictor) & 255;
    }
  }
  return { width, height, at: (x, y) => Array.from(pixels.subarray(y * stride + x * channels, y * stride + x * channels + 3)) };
}

export const isHostGround = (rgb) => HOST_GROUND.every((channel, i) => Math.abs(channel - rgb[i]) < HOST_GROUND_TOLERANCE);

const CORNER = 30;
const BAND = 6;
const EDGE_TOLERANCE = 2;
export const KARTE_MAX_PX = 760;

function hostGroundInBands(image) {
  const found = [];
  for (let y = CORNER; y < image.height - CORNER; y += 1) {
    for (let x = 0; x < BAND; x += 1) {
      if (isHostGround(image.at(x, y))) found.push(`Gastgrund im Band links ${x},${y}`);
      if (isHostGround(image.at(image.width - 1 - x, y))) found.push(`Gastgrund im Band rechts ${image.width - 1 - x},${y}`);
    }
  }
  for (let x = CORNER; x < image.width - CORNER; x += 1) {
    for (let y = 0; y < BAND; y += 1) {
      if (isHostGround(image.at(x, y))) found.push(`Gastgrund im Band oben ${x},${y}`);
      if (isHostGround(image.at(x, image.height - 1 - y))) found.push(`Gastgrund im Band unten ${x},${image.height - 1 - y}`);
    }
  }
  return found.slice(0, 3);
}

function cardRightEdge(image) {
  const row = Math.floor(image.height / 2);
  let edge = 0;
  for (let x = 0; x < image.width; x += 1) if (!isHostGround(image.at(x, row))) edge = x + 1;
  return edge;
}

function foreignCorners(image) {
  const corners = [
    [0, 0],
    [image.width - 1, 0],
    [0, image.height - 1],
    [image.width - 1, image.height - 1],
  ];
  return corners
    .filter(([x, y]) => !isHostGround(image.at(x, y)))
    .map(([x, y]) => `Ecke ${x},${y} zeigt ${image.at(x, y).join(",")} statt des Gastgrunds`);
}

export function befundeImRahmen(shot, frameWidth) {
  const image = decodePng(shot.png);
  const edge = cardRightEdge(image);
  const reported = shot.reported || { width: 0, height: 0 };
  return [
    ...(shot.width === frameWidth ? [] : [`Rahmen ${shot.width} px statt ${frameWidth} px`]),
    ...(edge >= frameWidth - EDGE_TOLERANCE ? [] : [`Karte endet bei ${edge} px statt am Rand ${frameWidth} px`]),
    ...foreignCorners(image),
    ...hostGroundInBands(image),
    ...(reported.width === frameWidth ? [] : [`gemeldete Breite ${reported.width} px statt Rahmenbreite ${frameWidth} px`]),
    ...(reported.height > 0 && reported.height <= KARTE_MAX_PX ? [] : [`gemeldete Höhe ${reported.height} px nicht in 1 bis ${KARTE_MAX_PX} px`]),
  ];
}
