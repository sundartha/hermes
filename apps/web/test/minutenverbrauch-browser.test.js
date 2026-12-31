import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrAnhalten, uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { LOOK_FUNCTIONS, assertContrast, tooSmall } from "./lesbarkeit.js";
import { NO_ANSWER, assertClean, clickByText, findChrome, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { assertReadable, focusLook, inPage } from "./startseite-im-browser.js";

const GATEWAY = "https://app.sundartha.com";
const OVERVIEW = `${GATEWAY}/api/minutenverbrauch`;
const PAGE = "/minutenverbrauch";
const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const LOADING_DEADLINE_MS = 30_000;
const LATE_ANSWER_MS = 29_000;
const MOST_TAB_STOPS = 20;
const PHONE = Object.freeze({ width: 320, height: 640 });
const DESKTOP = Object.freeze({ width: 1280, height: 800 });
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const WORDS = {
  de: {
    browserLanguage: "de-DE",
    choice: "Land deiner Hermes-Nummer",
    search: "Land suchen",
    columns: ["Land", "Festnetz", "Handy"],
    loading: "Die Übersicht wird geladen …",
    unavailable: "Die Übersicht ist gerade nicht verfügbar. Bitte versuche es später noch einmal.",
    explains: [/wie viele Minuten eine Gesprächsminute verbraucht/, /zu Beginn des Anrufs/],
  },
  en: {
    browserLanguage: "en-US",
    choice: "Country of your Hermes number",
    search: "Search country",
    columns: ["Country", "Landline", "Mobile"],
    loading: "The overview is loading …",
    unavailable: "The overview is not available right now. Please try again later.",
    explains: [/how many minutes one minute of talk time uses/, /at the start of the call/],
  },
};

const COUNTRIES = `{ "nummernlaender": ["US", "CA", "GB"], "laender": [
  { "land": "AT", "verbrauch": { "US": { "festnetz": [1, 1], "handy": [1, 1] }, "CA": { "festnetz": [1, 1], "handy": [1, 1] }, "GB": { "festnetz": [1, 1], "handy": [1, 1] } } },
  { "land": "IE", "verbrauch": { "US": { "festnetz": [1, 1], "handy": [1, 5] }, "CA": { "festnetz": [1, 1], "handy": [1, 5] }, "GB": { "festnetz": [1, 1], "handy": [1, 5] } } },
  { "land": "IT", "verbrauch": { "US": { "festnetz": [1, 1], "handy": [3, 3] }, "CA": { "festnetz": [1, 1], "handy": [3, 3] }, "GB": { "festnetz": [1, 1], "handy": [1, 1] } } },
  { "land": "PK", "verbrauch": { "US": { "festnetz": [1, 1], "handy": [1, 1] }, "CA": { "festnetz": [1, 1], "handy": [1, 1] }, "GB": { "festnetz": [1, 1], "handy": [1, 1] } } }
] }`;
const WITH_GERMANY = `{ "nummernlaender": ["US"], "laender": [
  { "land": "AT", "verbrauch": { "US": { "festnetz": [1, 1], "handy": [1, 1] } } },
  { "land": "CU", "verbrauch": { "US": { "festnetz": [6, 6], "handy": [6, 6] } } },
  { "land": "DE", "verbrauch": { "US": { "festnetz": [1, 1], "handy": [1, 1] } } }
] }`;
const LONG_NAMES = ["AN", "BA", "BQ", "CD", "CF", "GP/BL/MF", "GS", "HK", "IO", "MK", "PS", "ST", "TC", "TF", "UM", "VC", "VG", "VI"];
const LONG_LIST = `{ "nummernlaender": ["US"], "laender": [
  ${LONG_NAMES.map((land) => `{ "land": "${land}", "verbrauch": { "US": { "festnetz": [10, 18], "handy": [10, 18] } } }`).join(",\n  ")}
] }`;
const UNKNOWN_COUNTRY = `{ "nummernlaender": ["US"], "laender": [
  { "land": "IT", "verbrauch": { "US": { "festnetz": [1, 1], "handy": [3, 3] } } },
  { "land": "N/A", "verbrauch": { "US": { "festnetz": [1, 1], "handy": [1, 1] } } }
] }`;

const ALLOW_WEBSITE = Object.freeze({ "Access-Control-Allow-Origin": "*" });
const json = (status, body) => ({ status, headers: { ...ALLOW_WEBSITE, "Content-Type": "application/json" }, body });
const COUNTRIES_ANSWER = json(HTTP_OK, COUNTRIES);
const overviewIs = (reply) => (request) => (request.url === OVERVIEW ? reply : null);

const FAILURES = {
  "Hermes meldet 503": json(HTTP_UNAVAILABLE, `{ "error": "nicht_verfuegbar" }`),
  "Hermes ist nicht erreichbar": NO_ANSWER,
  "Die Antwort nennt ein Land, das es nicht gibt": json(HTTP_OK, UNKNOWN_COUNTRY),
};

function whatIsShown() {
  const main = document.querySelector("main");
  const search = [...main.querySelectorAll("input")].find(isShown);
  const table = [...main.querySelectorAll("table")].find(isShown);
  const rows = [...(table?.tBodies ?? [])].flatMap((body) => [...body.rows]).filter(isShown);
  const choice = [...main.querySelectorAll("select")].find(isShown);
  return {
    text: shownText(main),
    hasTable: Boolean(table),
    hasSearch: Boolean(search),
    stage: shownText(main.querySelector("h2").parentElement),
    rows: rows.map((row) => [...row.cells].map(shownText)),
    numberCountry: choice?.selectedOptions[0].text,
    numberCountries: [...(choice?.options ?? [])].map(({ text }) => text),
  };
}
const look = (tab) => tab.evaluate(`(() => { ${[isShown, shownText, whatIsShown].map(String).join("\n")}\n return whatIsShown(); })()`);

async function lookWhenLoaded(tab, lang) {
  const { loading } = WORDS[lang];
  await tab.until("Der Ladehinweis ist weg", `!document.querySelector("main").innerText.includes(${JSON.stringify(loading)})`).catch(() => null);
  await tab.settle();
  const seen = await look(tab);
  assert.ok(!seen.text.includes(loading), `Trotz Antwort steht der Ladehinweis noch da, gesehen: ${seen.text}, Skriptfehler: ${tab.scriptErrors.join(", ") || "keine"}`);
  return seen;
}

async function clickLabel(tab, scope, label) {
  assert.ok(await tab.evaluate(clickByText(`${scope} button`, label)), `kein sichtbarer Knopf „${label}“ in ${scope}`);
  await tab.settle();
}

const LOOK_OF_CHOICE = `(${focusLook})(document.querySelector("main select"))`;
async function tabToChoice(tab) {
  for (let stop = 0; stop < MOST_TAB_STOPS; stop += 1) {
    await tab.press("Tab");
    if (await tab.evaluate(`document.activeElement.matches("main select")`)) return;
  }
  assert.fail(`Nach ${MOST_TAB_STOPS} Tabulatortasten ist die Auswahl des Nummernlands nicht erreicht`);
}

async function chooseUkWithKeyboard(tab) {
  await tabToChoice(tab);
  await tab.press("ArrowRight");
  await tab.press("ArrowRight");
}

async function search(tab, typed) {
  await tab.evaluate(`document.querySelector("main input").focus()`);
  await tab.cdp("Input.insertText", { text: typed });
}

async function clickCountry(tab, country) {
  const clicked = await tab.evaluate(`(() => {
    const name = [...document.querySelectorAll("main tbody th")].find((cell) => cell.innerText === ${JSON.stringify(country)});
    name?.click();
    return Boolean(name);
  })()`);
  assert.ok(clicked, `In der Tabelle steht kein Land „${country}“`);
}

const HEIGHT_OF_GLASS = (network) => `document.querySelectorAll("main h2 ~ * svg")[${network}].getBoundingClientRect().height`;
const [LANDLINE, MOBILE] = [0, 1];

const REGISTER_LETTERS = `[...document.querySelectorAll("main tbody th")].map((name) => {
  const { content } = getComputedStyle(name, "::before");
  return [name.innerText, content === "none" ? "" : JSON.parse(content)];
})`;

function stageTests(visit, onOverview) {
  test("Steht Deutschland in der Übersicht, zeigt die Bühne zuerst Deutschland mit einer Minute je Gesprächsminute", () =>
    visit({ reply: json(HTTP_OK, WITH_GERMANY) }, async (tab) => {
      const { stage } = await lookWhenLoaded(tab, "de");
      assert.equal(stage, "Deutschland Eine Gesprächsminute verbraucht 1 Minute Festnetz 1 Minute Handy");
    }));

  onOverview("Ohne Deutschland in der Übersicht zeigt die Bühne das erste Land der Liste", "de", (tab, { stage }) => {
    assert.equal(stage, "Irland Eine Gesprächsminute verbraucht 1 Minute Festnetz 1 bis 5 Minuten Handy");
  });

  test("Wer „ita“ sucht, sieht nur noch Italien in der Tabelle und groß auf der Bühne, die Sanduhr fürs Handy wird größer als die fürs Festnetz", () =>
    visit({}, async (tab) => {
      await lookWhenLoaded(tab, "de");
      await search(tab, "ita");
      const { rows, stage } = await look(tab);
      assert.deepEqual(rows, [["Italien", "1", "3"]]);
      assert.equal(stage, "Italien Eine Gesprächsminute verbraucht 1 Minute Festnetz 3 Minuten Handy");
      await tab.until("Die Sanduhr fürs Handy ist größer als die fürs Festnetz", `${HEIGHT_OF_GLASS(MOBILE)} > ${HEIGHT_OF_GLASS(LANDLINE)}`);
    }));

  onOverview("Im Register der Tabelle steht über Irland ein I, über Österreich ein O und über Pakistan ein P, über Italien steht nichts", "de", async (tab) => {
    assert.deepEqual(await tab.evaluate(REGISTER_LETTERS), [["Irland", "I"], ["Italien", ""], ["Österreich", "O"], ["Pakistan", "P"]]);
  });

  test("Ein Klick auf Pakistan in der Tabelle zeigt Pakistan auf der Bühne, die Tabelle bleibt vollständig", () =>
    visit({}, async (tab) => {
      await lookWhenLoaded(tab, "de");
      await clickCountry(tab, "Pakistan");
      const { rows, stage } = await look(tab);
      assert.equal(stage, "Pakistan Eine Gesprächsminute verbraucht 1 Minute Festnetz 1 Minute Handy");
      assert.deepEqual(rows.map(([country]) => country), ["Irland", "Italien", "Österreich", "Pakistan"]);
    }));

  test("„EN“ nennt das Land auf der Bühne und den Verbrauch auf Englisch, die Suche bleibt stehen", () =>
    visit({}, async (tab) => {
      await lookWhenLoaded(tab, "de");
      await search(tab, "ita");
      await clickLabel(tab, "footer", "EN");
      const { rows, stage } = await look(tab);
      assert.deepEqual(rows, [["Italy", "1", "3"]]);
      assert.equal(stage, "Italy One minute of talk time uses 1 minute Landline 3 minutes Mobile");
    }));

  test("Findet die Suche kein Land, steht „Kein Land gefunden.“ da und keine leere Tabelle, die Bühne zeigt weiter das letzte Land", () =>
    visit({}, async (tab) => {
      await lookWhenLoaded(tab, "de");
      await search(tab, "Atlantis");
      const { text, hasTable, stage } = await look(tab);
      assert.ok(text.includes("Kein Land gefunden."), `Es fehlt „Kein Land gefunden.“, gesehen: ${text}`);
      assert.equal(hasTable, false, "Ohne Treffer steht eine leere Tabelle da");
      assert.equal(stage, "Irland Eine Gesprächsminute verbraucht 1 Minute Festnetz 1 bis 5 Minuten Handy");
    }));
}

function assertUnavailable(seen, lang) {
  assert.ok(seen.text.includes(WORDS[lang].unavailable), `Es fehlt „${WORDS[lang].unavailable}“, gesehen: ${seen.text}`);
  assert.equal(seen.hasTable, false, "Trotz des Fehlers steht eine Tabelle da");
  assert.equal(seen.hasSearch, false, "Trotz des Fehlers steht die Suche da, obwohl es nichts zu durchsuchen gibt");
  assert.equal(seen.stage, "", "Trotz des Fehlers stehen auf der Bühne ein Satz oder leere Zahlen, obwohl es keinen Verbrauch zu zeigen gibt");
  assert.ok(!seen.text.includes(WORDS[lang].loading), "Trotz des Fehlers steht der Ladehinweis noch da");
}

function assertLoading(seen) {
  assert.ok(seen.text.includes(WORDS.de.loading), `Es fehlt „${WORDS.de.loading}“, gesehen: ${seen.text}`);
  assert.equal(seen.hasTable, false, "Vor der Antwort steht schon eine Tabelle da");
  assert.equal(seen.hasSearch, false, "Vor der Antwort steht schon die Suche da");
}

function choiceTests(visit) {
  test("Mit einer Nummer aus den USA verbraucht Italien im Festnetz 1 und auf dem Handy 3 Minuten, nach Wahl von UK mit der Tastatur auf dem Handy 1", () =>
    visit({}, async (tab) => {
      const first = await lookWhenLoaded(tab, "de");
      assert.deepEqual(first.numberCountries, ["USA", "Kanada", "UK"]);
      assert.equal(first.numberCountry, "USA");
      assert.deepEqual(first.rows, [["Irland", "1", "1 bis 5"], ["Italien", "1", "3"], ["Österreich", "1", "1"], ["Pakistan", "1", "1"]]);

      const unfocused = await tab.evaluate(LOOK_OF_CHOICE);
      await chooseUkWithKeyboard(tab);

      const second = await look(tab);
      assert.equal(second.numberCountry, "UK");
      assert.deepEqual(second.rows, [["Irland", "1", "1 bis 5"], ["Italien", "1", "1"], ["Österreich", "1", "1"], ["Pakistan", "1", "1"]]);
      assert.notEqual(await tab.evaluate(LOOK_OF_CHOICE), unfocused, "Die Auswahl sieht mit Fokus genauso aus wie ohne");
    }));

  test("„EN“ wechselt Ländernamen, Reihenfolge und Text ohne Neuladen und behält das gewählte Nummernland", () =>
    visit({}, async (tab) => {
      await lookWhenLoaded(tab, "de");
      await chooseUkWithKeyboard(tab);
      const loadsBefore = tab.loads();

      await clickLabel(tab, "footer", "EN");

      const seen = await look(tab);
      assert.equal(seen.numberCountry, "UK");
      assert.deepEqual(seen.numberCountries, ["US", "Canada", "UK"]);
      assert.deepEqual(seen.rows, [["Austria", "1", "1"], ["Ireland", "1", "1 to 5"], ["Italy", "1", "1"], ["Pakistan", "1", "1"]]);
      assert.equal(tab.loads(), loadsBefore, "Der Sprachwechsel hat die Seite neu geladen");
    }));
}

function languageTests(visit, onOverview) {
  for (const [lang, { choice, search: searchName, columns, explains }] of Object.entries(WORDS)) {
    onOverview(`Browser spricht „${lang}“: Über der Tabelle steht, was die Zahl bedeutet und dass der Wert zu Beginn des Anrufs gilt`, lang, (tab, { text, rows }) => {
      assert.ok(rows.length > 0, `Keine Tabelle zu sehen, gesehen: ${text}`);
      const [aboveTable] = text.split(rows[0].join(" "));
      for (const fact of explains) assert.match(aboveTable, fact);
    });

    onOverview(`Browser spricht „${lang}“: Ein Vorleseprogramm nennt die Suche, die Auswahl und die drei Spalten beim Namen`, lang, async (tab) => {
      const spoken = await tab.readAloud(`document.querySelector("main")`);
      const named = (wanted) => spoken.filter(({ role }) => role === wanted).map(({ name }) => name);
      assert.deepEqual({ search: named("searchbox"), choice: named("combobox"), columns: named("columnheader") }, { search: [searchName], choice: [choice], columns });
    });
  }

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px breit: Auch lange Ländernamen und Spannen sind auf Deutsch und nach „EN“ auf Englisch ganz zu lesen, ohne seitliches Scrollen`, () =>
      visit({ size, reply: json(HTTP_OK, LONG_LIST) }, async (tab) => {
        await lookWhenLoaded(tab, "de");
        await clickLabel(tab, "[data-consent-root]", "Nur notwendige");
        await assertLongListReadable(tab, { columns: WORDS.de.columns, where: `${PAGE} auf Deutsch bei ${size.width} px` });
        await clickLabel(tab, "footer", "EN");
        await assertLongListReadable(tab, { columns: WORDS.en.columns, where: `${PAGE} auf Englisch bei ${size.width} px` });
      }));
  }
}

async function assertLongListReadable(tab, { columns, where }) {
  assert.equal((await look(tab)).rows.length, LONG_NAMES.length, `${where}: Es stehen nicht alle Länder da`);
  const seen = await tab.evaluate(inPage("whatIsShown()", { scope: "main" }));
  const shown = seen.texts.map(({ text }) => text);
  assert.deepEqual(columns.filter((column) => !shown.includes(column)), [], `${where}: Diese Spalten fehlen in der Sprache`);
  assertReadable(seen, where);
  assert.deepEqual(tooSmall(seen.texts), [], `${where}: zu kleine Schrift`);
  assertContrast(await tab.evaluate(inPage("textLooks()", { scope: "main", functions: LOOK_FUNCTIONS })), where);
}

function noTableTests(visit) {
  for (const [failure, reply] of Object.entries(FAILURES)) {
    test(`${failure}: Auf Deutsch und Englisch steht „gerade nicht verfügbar“ da und keine Tabelle`, () =>
      visit({ reply }, async (tab) => {
        assertUnavailable(await lookWhenLoaded(tab, "de"), "de");
        await clickLabel(tab, "footer", "EN");
        assertUnavailable(await look(tab), "en");
      }));
  }

  test("Antwortet Hermes nicht, steht 30 Sekunden lang der Ladehinweis da, danach „gerade nicht verfügbar“", () =>
    visit({ reply: new Promise(() => {}), clockStopped: true }, async (tab) => {
      await uhrVorstellen(tab, LOADING_DEADLINE_MS - 1);
      assertLoading(await look(tab));
      await uhrVorstellen(tab, 1);
      assertUnavailable(await look(tab), "de");
    }));

  test("Antwortet Hermes erst nach 29 Sekunden, ersetzt die Tabelle den Ladehinweis", () => {
    const { promise: reply, resolve: answerNow } = Promise.withResolvers();
    return visit({ reply, clockStopped: true }, async (tab) => {
      await uhrVorstellen(tab, LATE_ANSWER_MS);
      assertLoading(await look(tab));
      answerNow(COUNTRIES_ANSWER);
      const { rows } = await lookWhenLoaded(tab, "de");
      assert.deepEqual(rows[1], ["Italien", "1", "3"]);
    });
  });

  test("Ohne JavaScript sagt die Seite, dass die Übersicht JavaScript braucht, statt endlos zu laden", () =>
    visit({ lang: "en", scripts: false }, async (tab) => {
      const { text, hasTable } = await look(tab);
      assert.match(text, /JavaScript/);
      assert.ok(!text.includes(WORDS.en.loading), `Die Seite behauptet zu laden: ${text}`);
      assert.equal(hasTable, false, "Ohne Daten steht eine leere Tabelle da");
    }));
}

describe("Übersicht „Minutenverbrauch je Land“ im Browser", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = builtSite();
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function openPage({ size = DESKTOP, lang = "de", reply = COUNTRIES_ANSWER, scripts = true, clockStopped = false }) {
    const tab = await browser.openTab({ ...size, browserLanguage: WORDS[lang].browserLanguage, answer: overviewIs(reply) });
    if (clockStopped) await uhrAnhalten(tab);
    assert.equal(await tab.open(PAGE, { scripts }), HTTP_OK, `Die Website hat keine Seite ${PAGE}`);
    return tab;
  }

  async function visit(options, check) {
    const tab = await openPage(options);
    try {
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Auf der Seite ist ein Skript abgestürzt");
    } finally {
      await tab.close();
    }
  }

  const { onShared, describePages } = sharedPages(openPage);

  const onOverview = (name, lang, check) =>
    onShared(name, { lang }, async (tab) => {
      await check(tab, await lookWhenLoaded(tab, lang));
      assert.deepEqual(tab.scriptErrors, [], "Auf der Seite ist ein Skript abgestürzt");
    });

  choiceTests(visit);
  stageTests(visit, onOverview);
  languageTests(visit, onOverview);
  noTableTests(visit);

  onOverview("Die Seite holt genau einmal Daten, nur den Minutenverbrauch von Hermes, und hält die Content-Security-Policy ein", "de", async (tab, { hasTable }) => {
    assert.equal(hasTable, true, "Keine Tabelle zu sehen");
    assert.deepEqual(tab.requests.filter((url) => !url.startsWith(server.origin)), [OVERVIEW]);
    await assertClean(tab);
  });

  describePages();
});
