import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { pirschService } from "./pirsch-nachbau.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const SIZE = Object.freeze({ width: 1440, height: 900 });
const CODE = "0123456789abcdefghijABCDEFGHIJ01";
const CAMPAIGN = "utm_source=linkedin&utm_medium=social&utm_campaign=start&utm_content=profil-jk";
const LINKEDIN_POST = `/?${CAMPAIGN}&email=anna%40beispiel.de#preise`;
const GATEWAY = "https://app.sundartha.com";
const HTTP_NO_CONTENT = 204;
const DEADLINE_MS = 5_000;

describe("Besucherstatistik mit Pirsch", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;
  let port;

  before(async () => {
    site = buildSite("statistik-", "dist", { env: { ...isolatedEnvironment(), NODE_ENV: "production", PUBLIC_GATEWAY_URL: GATEWAY, PUBLIC_PIRSCH_CODE: CODE } });
    server = await serveSite(site.distDir);
    ({ port } = new URL(server.origin));
    browser = await openAt("sundartha.com");
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  const openAt = (host) => startBrowser(CHROME, `http://${host}:${port}`, [`--host-resolver-rules=MAP ${host} 127.0.0.1`, "--no-proxy-server"]);

  async function visit(path, run, visitor = browser) {
    const pirsch = pirschService();
    const answer = (request) => pirsch.answer(request) ?? (request.url.startsWith(`${GATEWAY}/`) ? { status: HTTP_NO_CONTENT, headers: { "Access-Control-Allow-Origin": "*" } } : null);
    const tab = await visitor.openTab({ ...SIZE, answer });
    const decide = async (label) => {
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", label)), `In der Cookie-Frage fehlt „${label}“`);
      await tab.settle();
    };
    const counted = async (kinds) => {
      const end = Date.now() + DEADLINE_MS;
      while (pirsch.counted.length < kinds.length && Date.now() < end) await tab.settle();
      assert.deepEqual(pirsch.counted.map(({ art }) => art), kinds, `Pirsch hat gezählt: ${JSON.stringify(pirsch.counted)}`);
    };
    try {
      await tab.open(path);
      await run({ tab, pirsch, decide, counted });
    } finally {
      await tab.close();
    }
  }

  test("Wer zustimmt, wird mit der Kampagne des Links gezählt, ohne Mailadresse, Sprungmarke und Bildschirmgröße", () =>
    visit(LINKEDIN_POST, async ({ tab, pirsch, decide, counted }) => {
      assert.deepEqual(pirsch.requests, [], "Pirsch erfährt schon vor der Zustimmung vom Besuch");
      const title = await tab.evaluate("document.title");
      await decide("Accept all");
      await counted(["Besuch"]);
      assert.deepEqual(pirsch.counted, [{ art: "Besuch", code: CODE, url: `http://sundartha.com:${port}/?${CAMPAIGN}`, "t": title }]);
      assert.deepEqual(await tab.violations(), [], "Die Content-Security-Policy aus render.yaml blockiert Pirsch");
    }));

  test("Wer nur Notwendiges erlaubt, wird nicht gezählt, auch nicht auf der nächsten Seite", () =>
    visit("/", async ({ tab, pirsch, decide }) => {
      await decide("Necessary only");
      await tab.open("/datenschutz");
      assert.deepEqual(pirsch.requests, []);
    }));

  test("Wer zugestimmt hat, wird auf jeder Seite einmal gezählt, und nach dem Widerruf nicht mehr", () =>
    visit("/datenschutz", async ({ tab, decide, counted }) => {
      await decide("Accept all");
      await counted(["Besuch"]);
      await tab.open("/impressum");
      await counted(["Besuch", "Besuch"]);
      assert.ok(await tab.evaluate(clickByText("footer button", "Cookie settings")), "Im Fuß fehlt „Cookie settings“");
      await tab.settle();
      await decide("Necessary only");
      await tab.open("/agb");
      await tab.settle();
      await counted(["Besuch", "Besuch"]);
    }));

  test("Wer einen Tarif wählt oder auf „Sign in“ klickt, wird mit diesem Klick gezählt", () =>
    visit("/", async ({ tab, pirsch, decide, counted }) => {
      await decide("Accept all");
      await counted(["Besuch"]);
      await tab.evaluate(`document.querySelector('a[href*="tarif=plus"]').click()`);
      await counted(["Besuch", "Klick"]);
      await tab.open("/");
      await counted(["Besuch", "Klick", "Besuch"]);
      await tab.evaluate(clickByText("header a", "Sign in"));
      await counted(["Besuch", "Klick", "Besuch", "Klick"]);
      const clicks = pirsch.counted.filter(({ art }) => art === "Klick");
      assert.deepEqual(clicks.map(({ identification_code: code, event_name: name, event_meta: details }) => ({ code, name, details })), [
        { code: CODE, name: "Tarif gewählt", details: { Tarif: "plus" } },
        { code: CODE, name: "Anmelden", details: {} },
      ]);
    }));

  test("Dieselbe Seite unter app.sundartha.com zählt nicht, auch nicht nach Zustimmung", async () => {
    const atApp = await openAt("app.sundartha.com");
    try {
      await visit(
        "/",
        async ({ pirsch, decide }) => {
          await decide("Accept all");
          assert.deepEqual(pirsch.requests, []);
        },
        atApp,
      );
    } finally {
      await atApp.stop();
    }
  });
});
