import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { uhrAnhalten, uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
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
const SEEN_MS = 1_000;
const CLOSE_DIALOGS = `document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close())`;

function startPage() {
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

  async function openVisit(path, { visitor = browser, clockStopped = false } = {}) {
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
    if (clockStopped) await uhrAnhalten(tab);
    await tab.open(path);
    return { tab, pirsch, decide, counted };
  }

  async function visit(path, options, run) {
    const opened = await openVisit(path, options);
    try {
      await run(opened);
    } finally {
      await opened.tab.close();
    }
  }

  let consented;
  const { onShared, describePages } = sharedPages(async () => {
    consented = await openVisit("/");
    await consented.decide("Accept all");
    await consented.counted(["Besuch"]);
    return consented.tab;
  });

  const afterConsent = (name, run) =>
    onShared(name, SIZE, async (tab) => {
      await tab.evaluate(CLOSE_DIALOGS);
      const before = consented.pirsch.counted.map(({ art }) => art);
      await run({ ...consented, countedOneMoreClick: () => consented.counted([...before, "Klick"]) });
    });

  return { visit, afterConsent, describePages, openAt, port: () => port };
}

function countsVisits({ visit, openAt, port }) {
  test("Wer zustimmt, wird mit der Kampagne des Links gezählt, ohne Mailadresse, Sprungmarke und Bildschirmgröße", () =>
    visit(LINKEDIN_POST, {}, async ({ tab, pirsch, decide, counted }) => {
      assert.deepEqual(pirsch.requests, [], "Pirsch erfährt schon vor der Zustimmung vom Besuch");
      const title = await tab.evaluate("document.title");
      await decide("Accept all");
      await counted(["Besuch"]);
      assert.deepEqual(pirsch.counted, [{ art: "Besuch", code: CODE, url: `http://sundartha.com:${port()}/?${CAMPAIGN}`, "t": title }]);
      assert.deepEqual(await tab.violations(), [], "Die Content-Security-Policy aus render.yaml blockiert Pirsch");
    }));

  test("Wer nur Notwendiges erlaubt, wird nicht gezählt, auch nicht auf der nächsten Seite", () =>
    visit("/", {}, async ({ tab, pirsch, decide }) => {
      await decide("Necessary only");
      await tab.open("/datenschutz");
      assert.deepEqual(pirsch.requests, []);
    }));

  test("Wer zugestimmt hat, wird auf jeder Seite einmal gezählt, und nach dem Widerruf nicht mehr", () =>
    visit("/datenschutz", {}, async ({ tab, decide, counted }) => {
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
    visit("/", {}, async ({ tab, pirsch, decide, counted }) => {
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
      await visit("/", { visitor: atApp }, async ({ pirsch, decide }) => {
        await decide("Accept all");
        assert.deepEqual(pirsch.requests, []);
      });
    } finally {
      await atApp.stop();
    }
  });
}

const lastClick = ({ counted }) => {
  const { event_name: name, event_meta: details } = counted.at(-1);
  return { name, details };
};

function countsInteractions({ afterConsent }) {
  for (const [what, selector, expected] of [
    ["Claude verbindet", ".vb a[data-zu]", { name: "KI verbinden", details: { Weg: "Claude" } }],
    ["den Auftrag für einen anderen Assistenten kopiert", ".vb .vb-kopie", { name: "KI verbinden", details: { Weg: "Auftrag kopiert" } }],
    ["uns im Fuß eine Mail schreibt", 'footer a[href^="mailto:"]', { name: "Kontakt per E-Mail", details: {} }],
  ]) {
    afterConsent(`Wer zugestimmt hat und ${what}, wird mit diesem Klick gezählt`, async ({ tab, pirsch, countedOneMoreClick }) => {
      await tab.evaluate(`{
        const element = document.querySelector(${JSON.stringify(selector)});
        element.addEventListener("click", (event) => event.preventDefault(), { once: true });
        element.click();
      }`);
      await countedOneMoreClick();
      assert.deepEqual(lastClick(pirsch), expected);
    });
  }

  afterConsent("Wer den Beispielanruf annimmt, wird damit einmal gezählt", async ({ tab, pirsch, countedOneMoreClick }) => {
    await tab.evaluate(`document.querySelector(".hy").classList.remove("aus")`);
    await tab.evaluate(`document.querySelector(".hy-schieber").click()`);
    await countedOneMoreClick();
    assert.deepEqual(lastClick(pirsch), { name: "Beispielanruf angenommen", details: {} });
  });

  afterConsent("Wer einen Wunsch abschickt, wird damit gezählt, ohne den Text des Wunsches", async ({ tab, pirsch, countedOneMoreClick }) => {
    await tab.evaluate(`{
      const form = document.querySelector("[data-wunsch]");
      form.elements.wunsch.value = "Ruf bitte meine Oma an";
      form.requestSubmit();
    }`);
    await countedOneMoreClick();
    assert.deepEqual(lastClick(pirsch), { name: "Wunsch abgeschickt", details: {} });
  });
}

function countsLookingAtPrices({ visit }) {
  const scrollTo = async (tab, selector) => {
    await tab.evaluate(`document.querySelector("${selector}").scrollIntoView({ behavior: "instant", block: "center" })`);
    await tab.settle();
  };

  test("Wer die Preise eine Sekunde lang ansieht, wird damit einmal gezählt, auch wenn er später zurückkommt", () =>
    visit("/", { clockStopped: true }, async ({ tab, pirsch, decide, counted }) => {
      await decide("Accept all");
      await counted(["Besuch"]);
      await scrollTo(tab, "#preise");
      await uhrVorstellen(tab, SEEN_MS - 1);
      await counted(["Besuch"]);
      await uhrVorstellen(tab, 1);
      await counted(["Besuch", "Klick"]);
      assert.deepEqual(lastClick(pirsch), { name: "Preise angesehen", details: {} });
      await scrollTo(tab, "footer");
      await scrollTo(tab, "#preise");
      await uhrVorstellen(tab, SEEN_MS);
      await counted(["Besuch", "Klick"]);
    }));

  test("Wer nur Notwendiges erlaubt, wird auch beim Ansehen der Preise und beim Kontakt nicht gezählt", () =>
    visit("/", { clockStopped: true }, async ({ tab, pirsch, decide }) => {
      await decide("Necessary only");
      await scrollTo(tab, "#preise");
      await uhrVorstellen(tab, SEEN_MS);
      await tab.evaluate(`document.querySelector('footer a[href^="mailto:"]').click()`);
      await tab.ruhe();
      assert.deepEqual(pirsch.requests, []);
    }));
}

describe("Besucherstatistik mit Pirsch", { skip: SKIP }, () => {
  const page = startPage();
  countsVisits(page);
  countsInteractions(page);
  countsLookingAtPrices(page);
  page.describePages();
});
