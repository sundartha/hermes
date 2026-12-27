import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrAnhalten, uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";

const ZEITGRENZE_MS = 120_000;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const WINDOW = Object.freeze({ width: 800, height: 600 });
const FOUR_ANSWERS = Object.freeze(["Antwort 1", "Antwort 2", "Antwort 3", "Antwort 4"]);
const HTTP_OK = 200;
const A_SECOND_MS = 1000;
const A_MINUTE_MS = 60_000;
const ODD_TIME_MS = 1234;
const AFTER_THE_PAGE_CHANGE_MS = 5000;
const WHEEL_PX = 200;
const TIME_OF_PAGE = "({ date: Date.now(), newDate: new Date().getTime(), sinceLoad: performance.now() })";

const PAGE = `<!doctype html><title>Uhr</title>
<button onclick="log.push('Klick')">Klick</button>
<p style="height: 3000px">Lange Seite</p>
<script>
  window.log = [];
  const note = (what) => () => log.push(what);
  const askFourTimes = async () => {
    for (const step of [1, 2, 3, 4]) {
      await (await fetch("/antwort?" + step)).text();
      await new Promise((next) => setTimeout(next, 0));
      log.push("Antwort " + step);
    }
  };
</script>`;

const TIMERS = [
  {
    name: "Ein Zeitgeber über 4.000 ms läuft nach 3.999 ms noch nicht, nach einer weiteren Millisekunde genau einmal",
    script: `setTimeout(note("4000"), 4000)`,
    steps: [{ forward: 3999, ran: [] }, { forward: 1, ran: ["4000"] }, { forward: 8000, ran: ["4000"] }],
  },
  {
    name: "Ein wiederkehrender Zeitgeber läuft je Abstand einmal, bis er gelöscht wird",
    script: `const every = setInterval(note("Takt"), 1000); setTimeout(() => clearInterval(every), 3500)`,
    steps: [{ forward: 999, ran: [] }, { forward: 1, ran: ["Takt"] }, { forward: 2000, ran: ["Takt", "Takt", "Takt"] }, { forward: 5000, ran: ["Takt", "Takt", "Takt"] }],
  },
  {
    name: "Mehrere Zeitgeber laufen in der Reihenfolge ihrer Fälligkeit, gelöschte nie",
    script: `setTimeout(note("300"), 300); setTimeout(note("100"), 100); const never = setTimeout(note("gelöscht"), 150); setTimeout(note("200"), 200); clearTimeout(never)`,
    steps: [{ forward: 1000, ran: ["100", "200", "300"] }],
  },
  {
    name: "Stellt ein Zeitgeber den nächsten, zählt dessen Frist ab seiner eigenen Fälligkeit",
    script: `const begin = Date.now(); const noteTime = () => log.push(Date.now() - begin + " ms"); setTimeout(() => { noteTime(); setTimeout(() => { noteTime(); setTimeout(noteTime, 1000); }, 0); }, 1000)`,
    steps: [{ forward: 2000, ran: ["1000 ms", "1000 ms", "2000 ms"] }],
  },
  {
    name: "Der Bildtakt der Seite läuft nur beim Vorstellen",
    script: `requestAnimationFrame(note("Bild")); const never = requestAnimationFrame(note("gelöscht")); cancelAnimationFrame(never)`,
    steps: [{ forward: 0, ran: [] }, { forward: 20, ran: ["Bild"] }, { forward: 1000, ran: ["Bild"] }],
  },
];

const htmlPage = (body) => ({ status: HTTP_OK, type: "text/html; charset=utf-8", body });
let secondAnswerComes = Promise.resolve();
async function respond({ path, query }) {
  if (path !== "/antwort") return htmlPage(PAGE);
  if (query.has("2")) await secondAnswerComes;
  return { status: HTTP_OK, type: "text/plain", body: "da" };
}

let server;
let browser;

before(async () => {
  if (SKIP) return;
  server = await serveSite(".", { csp: "default-src 'self' 'unsafe-inline'", respond });
  browser = await startBrowser(CHROME, server.origin);
});

after(async () => {
  await browser?.stop();
  await server?.close();
});

async function withStoppedClock(check, options) {
  const tab = await browser.openTab({ ...WINDOW, ...options });
  try {
    await uhrAnhalten(tab);
    assert.equal(await tab.open("/"), HTTP_OK);
    await check(tab);
    assert.deepEqual(tab.scriptErrors, []);
  } finally {
    await tab.close();
  }
}

const logOf = (tab) => tab.evaluate("log");

describe("Testuhr im Browser: Zeitgeber, Datum und Bildtakt der Seite", { skip: SKIP }, () => {
  for (const { name, script, steps } of TIMERS) {
    test(name, { timeout: ZEITGRENZE_MS }, () =>
      withStoppedClock(async (tab) => {
        await tab.evaluate(`{ ${script}; }`);
        const seen = [];
        for (const { forward } of steps) {
          await uhrVorstellen(tab, forward);
          seen.push({ forward, ran: await logOf(tab) });
        }
        assert.deepEqual(seen, steps, "Je Schritt: forward sind die vorgestellten Millisekunden, ran ist, was bis dahin gelaufen ist");
      }));
  }

  test("Ein Zeitgeber ohne Frist läuft auch bei stehender Uhr", { timeout: ZEITGRENZE_MS }, () =>
    withStoppedClock(async (tab) => {
      await tab.evaluate(`setTimeout(note("sofort"), 0); setTimeout(note("ohne Angabe"))`);
      await tab.until("Beide Zeitgeber sind gelaufen", "log.length === 2");
      assert.deepEqual(await logOf(tab), ["sofort", "ohne Angabe"]);
    }));

  test("Datum und Messuhr der Seite stehen und rücken genau um den vorgestellten Betrag vor", { timeout: ZEITGRENZE_MS }, () =>
    withStoppedClock(async (tab) => {
      const start = await tab.evaluate(TIME_OF_PAGE);
      await tab.settle();
      assert.deepEqual(await tab.evaluate(TIME_OF_PAGE), start, "Die Zeit der Seite läuft von selbst");
      await uhrVorstellen(tab, ODD_TIME_MS);
      const later = await tab.evaluate(TIME_OF_PAGE);
      assert.deepEqual([later.date - start.date, later.newDate - start.newDate, Math.round(later.sinceLoad - start.sinceLoad)], [ODD_TIME_MS, ODD_TIME_MS, ODD_TIME_MS]);
    }));

  test("Nach Seitenwechsel und Neuladen gilt die vorgestellte Zeit weiter", { timeout: ZEITGRENZE_MS }, () =>
    withStoppedClock(async (tab) => {
      const start = await tab.evaluate("Date.now()");
      await uhrVorstellen(tab, A_MINUTE_MS);
      await tab.open("/zweite");
      assert.equal((await tab.evaluate("Date.now()")) - start, A_MINUTE_MS, "nach dem Seitenwechsel");
      await tab.reload();
      assert.equal((await tab.evaluate("Date.now()")) - start, A_MINUTE_MS, "nach dem Neuladen");
    }));

  test("Wechselt ein Zeitgeber beim Vorstellen die Seite, beginnt die neue bei der vorgestellten Zeit", { timeout: ZEITGRENZE_MS }, () =>
    withStoppedClock(async (tab) => {
      const start = await tab.evaluate("Date.now()");
      await tab.evaluate(`setTimeout(() => location.assign("/zweite"), 1000), null`);
      await uhrVorstellen(tab, AFTER_THE_PAGE_CHANGE_MS);
      assert.deepEqual(await tab.evaluate(`[location.pathname, Date.now() - ${start}]`), ["/zweite", AFTER_THE_PAGE_CHANGE_MS]);
    }));

  test("Skripte, die der Test vor der Seite einsetzt, setzen auf der stehenden Uhr auf", { timeout: ZEITGRENZE_MS }, () =>
    withStoppedClock(async (tab) => {
      const start = await tab.evaluate("clockBeforePage()");
      await uhrVorstellen(tab, A_SECOND_MS);
      assert.equal((await tab.evaluate("clockBeforePage()")) - start, A_SECOND_MS);
    }, { beforeScripts: ["window.clockBeforePage = Date.now.bind(Date);"] }));
});

describe("Testuhr im Browser: Bedienen der Seite und Warten auf Ruhe", { skip: SKIP }, () => {
  test("Maus, Tastatur und Mausrad wirken auch bei stehender Uhr", { timeout: ZEITGRENZE_MS }, () =>
    withStoppedClock(async (tab) => {
      await tab.clickOn("Knopf", `document.querySelector("button")`);
      await tab.press("Enter");
      assert.deepEqual(await logOf(tab), ["Klick", "Klick"]);
      await tab.turnWheel(-WHEEL_PX);
      assert.equal(await tab.evaluate("scrollY"), WHEEL_PX);
    }));

  test("Löst eine Antwort die nächste Anfrage aus, endet tab.ruhe() erst, wenn auch diese beantwortet ist", { timeout: ZEITGRENZE_MS }, () =>
    withStoppedClock(async (tab) => {
      const slow = Promise.withResolvers();
      secondAnswerComes = slow.promise;
      await tab.evaluate("askFourTimes(), null");
      let rests = false;
      const resting = tab.ruhe().then(() => { rests = true; });
      await tab.until("Die erste Antwort ist da", "log.length === 1");
      await tab.settle();
      await tab.settle();
      const restedTooEarly = rests;
      slow.resolve();
      await resting;
      assert.equal(restedTooEarly, false, "tab.ruhe() endet, obwohl eine Antwort aussteht");
      assert.deepEqual(await logOf(tab), FOUR_ANSWERS);
    }));

  test("Nach dem Vorstellen und nach tab.ruhe() ist jede Kette von Anfragen beantwortet", { timeout: ZEITGRENZE_MS }, () =>
    withStoppedClock(async (tab) => {
      await tab.evaluate("setTimeout(askFourTimes, 1000), null");
      await uhrVorstellen(tab, A_SECOND_MS);
      assert.deepEqual(await logOf(tab), FOUR_ANSWERS, "nach dem Vorstellen");
      await tab.evaluate("askFourTimes(), null");
      await tab.ruhe();
      assert.deepEqual(await logOf(tab), [...FOUR_ANSWERS, ...FOUR_ANSWERS], "nach tab.ruhe()");
    }));

  test("Eine Antwort, die der Test mit tab.hold zurückhält, hält das Vorstellen nicht auf und kommt nach dem Freigeben an", { timeout: ZEITGRENZE_MS }, () =>
    withStoppedClock(async (tab) => {
      const held = tab.hold(/^\/antwort$/);
      await tab.evaluate("askFourTimes(), null");
      await uhrVorstellen(tab, A_SECOND_MS);
      assert.deepEqual(await logOf(tab), []);
      held.release();
      await tab.ruhe();
      assert.deepEqual(await logOf(tab), FOUR_ANSWERS);
    }));

  test("Eine Antwort, die der Test als offenes Promise zurückhält, hält das Vorstellen nicht auf und kommt nach dem Freigeben an", { timeout: ZEITGRENZE_MS }, () => {
    const late = Promise.withResolvers();
    return withStoppedClock(async (tab) => {
      await tab.evaluate(`fetch("/spaet").then(note("Antwort")), null`);
      await uhrVorstellen(tab, A_SECOND_MS);
      assert.deepEqual(await logOf(tab), []);
      late.resolve({ body: "da" });
      await tab.ruhe();
      assert.deepEqual(await logOf(tab), ["Antwort"]);
    }, { answer: ({ url }) => (url.endsWith("/spaet") ? late.promise : null) });
  });

  test("Wird die Uhr erst nach dem Öffnen der Seite angehalten, sagt die Meldung, was zu tun ist", { timeout: ZEITGRENZE_MS }, async () => {
    const tab = await browser.openTab(WINDOW);
    try {
      await tab.open("/");
      await assert.rejects(tab.uhr.anhalten(), /muss vor open\(\) stehen/);
    } finally {
      await tab.close();
    }
  });
});
