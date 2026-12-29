import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { askCard, assertCardShows, DESKTOP, goToScene, STORY_CLOCK, TAVERN } from "./anrufkarte-im-browser.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const WEB_ROOT = join(ROOT, "apps/web");
const ENVIRONMENT = { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" };
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const START_DEADLINE_MS = 60_000;
const POLL_MS = 100;
const CARD_WHILE_DIALING = { shows: ["Hermes is calling The Laurel Tavern.", "Assignment", "Book a cook for tonight, 40 guests.", "Cancel call"] };
const COPIED = ["tsconfig.json", "src/ui", "apps/web/astro.config.mjs", "apps/web/package.json", "apps/web/public", "apps/web/src"];

function changeInCopy(file, from, to) {
  const before = readFileSync(file, "utf8");
  assert.ok(before.includes(from), `Testaufbau: „${from}“ steht in ${file}`);
  writeFileSync(file, before.replaceAll(from, to));
}

function copyWithPackagesOfWebsiteOnly(context) {
  const copy = mkdtempSync(join(tmpdir(), "website-kopie-"));
  context.after(() => rmSync(copy, { recursive: true, force: true }));
  mkdirSync(join(copy, "apps/web"), { recursive: true });
  for (const path of COPIED) cpSync(join(ROOT, path), join(copy, path), { recursive: true });
  symlinkSync(join(WEB_ROOT, "node_modules"), join(copy, "apps/web/node_modules"));
  return copy;
}

async function openStoryInTavern(context, origin) {
  const browser = await startBrowser(CHROME, origin);
  context.after(() => browser.stop());
  const tab = await browser.openTab({ ...DESKTOP, beforeScripts: [STORY_CLOCK] });
  await tab.open("/");
  await goToScene(tab, TAVERN);
  return tab;
}

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  await once(probe, "close");
  return port;
}

async function startDevServer(context) {
  const port = await freePort();
  const astro = join(WEB_ROOT, "node_modules/astro/bin/astro.mjs");
  const server = spawn(process.execPath, [astro, "dev", "--ignore-lock", "--host", "127.0.0.1", "--port", String(port)], { cwd: WEB_ROOT, env: ENVIRONMENT });
  const output = [];
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (part) => output.push(part));
  const ended = once(server, "exit");
  context.after(() => {
    server.kill();
    return ended;
  });
  const origin = `http://127.0.0.1:${port}`;
  const end = Date.now() + START_DEADLINE_MS;
  while (!(await fetch(origin).catch(() => null))) {
    assert.ok(server.exitCode === null && Date.now() < end, `Der Entwicklungsserver antwortet nicht:\n${output.join("")}`);
    await pause(POLL_MS);
  }
  return origin;
}

describe("Anrufkarte der Website aus src/ui", { skip: SKIP }, () => {
  test("Eine geänderte Beschriftung und Farbe der Karte unter src/ui steht nach dem nächsten Bau auf der Website, auch wenn nur apps/web seine Pakete hat", async (context) => {
    const copy = copyWithPackagesOfWebsiteOnly(context);
    changeInCopy(join(copy, "src/ui/widgets/call/geruest.html"), "Cancel call", "Hang up now");
    changeInCopy(join(copy, "src/ui/hud-card-css.ts"), "--fg:light-dark(#1e1b17,", "--fg:light-dark(rgb(1, 2, 3),");

    const site = buildSite("geschichte-kopie-", "dist", { env: ENVIRONMENT, webRoot: join(copy, "apps/web") });
    context.after(() => removeBuild(site.workDir));
    const served = await serveSite(site.distDir);
    context.after(() => served.close());

    const tab = await openStoryInTavern(context, served.origin);
    await assertCardShows(tab, { shows: ["Hang up now"], hides: ["Cancel call"] }, "Karte nach der geänderten Beschriftung");
    assert.equal(await askCard(tab, "getComputedStyle(shownCard()).color"), "rgb(1, 2, 3)", "Schriftfarbe der Karte");
  });

  test("Der Entwicklungsserver der Website zeigt die Karte und liefert ihren Code, aber keine Datei außerhalb von apps/web und src/ui", async (context) => {
    const origin = await startDevServer(context);
    const statusOf = async (path) => (await fetch(`${origin}/@fs${join(ROOT, path)}`)).status;
    assert.deepEqual(
      { "src/ui/widgets/call/karte.ts": await statusOf("src/ui/widgets/call/karte.ts"), "package.json": await statusOf("package.json") },
      { "src/ui/widgets/call/karte.ts": HTTP_OK, "package.json": HTTP_FORBIDDEN },
    );
    await assertCardShows(await openStoryInTavern(context, origin), CARD_WHILE_DIALING, "Karte im Entwicklungsserver");
  });
});
