import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { umamiService } from "./umami-nachbau.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const SIZE = Object.freeze({ width: 1440, height: 900 });
const LINKEDIN_POST = "/?utm_source=linkedin&utm_medium=social&utm_campaign=start&utm_content=profil-jk&email=anna%40beispiel.de#preise";
const HTTP_NO_CONTENT = 204;
const GATEWAY = "https://app.sundartha.com/";
const DEADLINE_MS = 5_000;
const VISIT_ONLY = 1;
const VISIT_AND_PLAN = 2;
const VISIT_PLAN_AND_SIGN_IN = 3;

const renderYaml = readFileSync(new URL("../../../render.yaml", import.meta.url), "utf8");
const website = renderYaml.slice(renderYaml.indexOf("name: hermes-web"));
const LIVE_SETTINGS = Object.fromEntries([...website.matchAll(/key: (PUBLIC_\w+)\s+value: "?([^"\s]+)"?/g)].map(([, key, value]) => [key, value]));

describe("Besucherstatistik mit Umami auf sundartha.com", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;
  let origin;

  before(async () => {
    site = buildSite("umami-", "dist", { env: { ...isolatedEnvironment(), NODE_ENV: "production", ...LIVE_SETTINGS } });
    server = await serveSite(site.distDir);
    origin = server.origin.replace("127.0.0.1", "sundartha.com");
    browser = await startBrowser(CHROME, origin, ["--host-resolver-rules=MAP sundartha.com 127.0.0.1", "--no-proxy-server"]);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function visit(path, run) {
    const umami = umamiService();
    const answer = (request) => umami.answer(request) ?? (request.url.startsWith(GATEWAY) ? { status: HTTP_NO_CONTENT, headers: { "Access-Control-Allow-Origin": "*" } } : null);
    const tab = await browser.openTab({ ...SIZE, answer });
    const decide = async (label) => {
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", label)), `In der Cookie-Frage fehlt „${label}“`);
      await tab.settle();
    };
    const counted = async (count) => {
      const end = Date.now() + DEADLINE_MS;
      while (umami.counted.length < count && Date.now() < end) await tab.settle();
      assert.equal(umami.counted.length, count, `Umami hat gezählt: ${JSON.stringify(umami.counted)}`);
    };
    try {
      await tab.open(path);
      await run({ tab, umami, decide, counted });
    } finally {
      await tab.close();
    }
  }

  test("Wer zustimmt, wird mit der Kampagne des Links gezählt, ohne Mailadresse und Sprungmarke, und die Seite erlaubt beide Adressen von Umami", () =>
    visit(LINKEDIN_POST, async ({ tab, umami, decide, counted }) => {
      assert.equal(umami.scriptLoads(), 0, "Umami lädt schon vor der Zustimmung");
      await decide("Accept all");
      await counted(VISIT_ONLY);
      const [{ website: id, url, hostname }] = umami.counted;
      assert.deepEqual({ id, url, hostname }, {
        id: "b1e2f65d-3c4a-4e22-9599-9396e3ca68ac",
        url: `${origin}/?utm_source=linkedin&utm_medium=social&utm_campaign=start&utm_content=profil-jk`,
        hostname: "sundartha.com",
      });
      assert.deepEqual(await tab.violations(), [], "Die Content-Security-Policy aus render.yaml blockiert Umami");
    }));

  test("Wer nur Notwendiges erlaubt, lädt Umami nicht, auch nicht auf der nächsten Seite", () =>
    visit("/", async ({ tab, umami, decide }) => {
      await decide("Necessary only");
      await tab.open("/datenschutz");
      assert.deepEqual({ scriptLoads: umami.scriptLoads(), counted: umami.counted }, { scriptLoads: 0, counted: [] });
    }));

  test("Wer die Zustimmung widerruft, wird danach nicht mehr gezählt", () =>
    visit("/datenschutz", async ({ tab, umami, decide, counted }) => {
      await decide("Accept all");
      await counted(VISIT_ONLY);
      const before = tab.loads();
      assert.ok(await tab.evaluate(clickByText("footer button", "Cookie settings")), "Im Fuß fehlt „Cookie settings“");
      await tab.settle();
      await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only"));
      await tab.until("Seite nach dem Widerruf neu geladen", "document.readyState === 'complete'");
      while (tab.loads() === before) await tab.settle();
      await tab.open("/impressum");
      assert.deepEqual({ scriptLoads: umami.scriptLoads(), counted: umami.counted.length }, { scriptLoads: 1, counted: VISIT_ONLY });
    }));

  test("Wer einen Tarif wählt oder auf „Sign in“ klickt, wird mit diesem Klick gezählt", () =>
    visit("/", async ({ tab, umami, decide, counted }) => {
      await decide("Accept all");
      await counted(VISIT_ONLY);
      await tab.evaluate(`document.querySelector('a[href*="tarif=plus"]').click()`);
      await counted(VISIT_AND_PLAN);
      await tab.evaluate(`document.querySelector("header a:last-of-type").click()`);
      await counted(VISIT_PLAN_AND_SIGN_IN);
      assert.deepEqual(umami.counted.slice(1).map(({ name, data }) => ({ name, data })), [{ name: "Tarif gewählt", data: { tarif: "plus" } }, { name: "Anmelden", data: {} }]);
    }));
});
