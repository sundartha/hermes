import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sharedPages } from "./gemeinsame-seite.js";
import { NO_SHEET, WAYS_TO_CLOSE_WINDOW, WINDOW_OPEN, WINDOW_TEXTS, inPage, windowSays } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, DESKTOP, PHONE, SKIP, TAB_AND_CLOCK, account, answerStateWith, assertTranslated, cardSays, clickLanguage,
  comeBackAfterAMinute, lookWhen, openAccountTab, openPage, signedOut, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const ROW = ["Deine Gespräche", "Wortlaut wird gelöscht", "Mehr dazu"];
const EN_ROW = ["Your conversations", "Transcripts are deleted", "Learn more"];
const HALF_SCREEN = Object.freeze({ width: 900, height: 1043 });

const button = (name) => `shownButton(${JSON.stringify(name)}, { scope: shownCard() ?? document.createElement("aside") })`;
const LAST_CARD_TEXTS = inPage(`shownTexts(shownCard()).slice(-${ROW.length})`);
const PRIVACY_LINKS = inPage(`[...document.querySelectorAll("dialog[open] a[href]")].filter(isShown).map((link) => link.getAttribute("href"))`);
const customer = (options) => ({ language }) => account({ language, ...options });

async function openWindow(tab, row) {
  await tab.until(`In der Karte steht „${row[1]}“`, cardSays(row[1]));
  await tab.settle();
  await tab.clickOn(`„${row[2]}“`, inPage(button(row[2])));
  await tab.until("Das Fenster ist offen", WINDOW_OPEN);
}

async function withOpenWindow({ lang = "de", row = ROW }, check) {
  await withTab({ size: PHONE, lang, reply: customer(), beforeScripts: [TAB_AND_CLOCK] }, async (tab) => {
    await openPage(tab);
    await openWindow(tab, row);
    await check(tab);
  });
}

const { onShared, describePages } = sharedPages(async ({ width, height, lang }) => {
  const tab = await openAccountTab({ size: { width, height }, lang, reply: customer() });
  await openPage(tab);
  return tab;
});

const onOpenWindow = (name, check) =>
  onShared(name, { ...PHONE, lang: "de" }, async (tab) => {
    if (!(await tab.evaluate(WINDOW_OPEN))) await openWindow(tab, ROW);
    await check(tab);
  });

describe("Neuer Kundenbereich /app: Was mit den Gesprächen gespeichert wird", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const [who, options, row] of [
    ["Am Handy, noch ohne Anruf", { size: PHONE }, ROW],
    ["Im halben Fenster, mit Anruf", { size: HALF_SCREEN, calls: [CALL] }, ROW],
    ["Am Rechner, Zahlung offen", { size: DESKTOP, zustand: "zahlung_offen" }, ROW],
    ["Auf Englisch", { size: DESKTOP, lang: "en" }, EN_ROW],
  ]) {
    test(`${who}: Die Karte endet mit „${row.join(" | ")}“, nichts ragt über den Rand`, async () => {
      await withTab({ size: options.size, lang: options.lang, reply: customer(options) }, async (tab) => {
        await openPage(tab);
        const seen = await lookWhen(tab, `In der Karte steht „${row[1]}“`, cardSays(row[1]));
        assert.deepEqual(await tab.evaluate(LAST_CARD_TEXTS), row);
        assert.equal(seen.scrollWidth, options.size.width);
      });
    });
  }

  onOpenWindow("Das Fenster sagt, wann der Wortlaut gelöscht wird, dass kein Ton aufgenommen wird, wie lange die Zusammenfassung bleibt und was beim Assistenten liegt", async (tab) => {
    const text = (await tab.evaluate(WINDOW_TEXTS)).join(" ");
    assert.match(text, /Wortlaut[^.]*sobald die Zusammenfassung fertig ist, spätestens 24 Stunden nach dem Anruf/);
    assert.match(text, /Ton[^.]*nicht auf/);
    assert.match(text, /Zusammenfassung[^.]*30 Tage/);
    assert.match(text, /Assistent[^.]*lösch/);
  });

  onOpenWindow("Aus dem Fenster führt genau ein Link, und zwar zur Datenschutzerklärung (de)", async (tab) => {
    assert.deepEqual(await tab.evaluate(PRIVACY_LINKS), ["/datenschutz/"]);
  });

  test("Aus dem Fenster führt genau ein Link, und zwar zur Datenschutzerklärung (en)", async () => {
    await withOpenWindow({ lang: "en", row: EN_ROW }, async (tab) => {
      assert.deepEqual(await tab.evaluate(PRIVACY_LINKS), ["/legal/privacy/"]);
    });
  });

  for (const [way, close] of WAYS_TO_CLOSE_WINDOW) {
    onOpenWindow(`Das Fenster schließt durch ${way}, danach steht der Fokus wieder auf „${ROW[2]}“`, async (tab) => {
      await tab.settle();
      await close(tab);
      await tab.until("Das Fenster ist zu", NO_SHEET);
      assert.ok(await tab.evaluate(inPage(`${button(ROW[2])} === document.activeElement`)), `Der Fokus steht nicht auf „${ROW[2]}“`);
    });
  }

  test("Läuft die Anmeldung ab, während das Fenster offen ist, geht es zu", async () => {
    await withOpenWindow({}, async (tab) => {
      answerStateWith(signedOut);
      await comeBackAfterAMinute(tab);
      await tab.until("Der Hinweis auf die abgelaufene Anmeldung steht da", textIsShown("Deine Anmeldung ist abgelaufen"));
      assert.equal(await tab.evaluate(WINDOW_OPEN), false, "Das Fenster liegt noch über der Anmeldung");
    });
  });

  test("EN schaltet in der Karte und im offenen Fenster jeden Text um", async () => {
    await withOpenWindow({}, async (tab) => {
      const german = await lookWhen(tab, "Das Fenster nennt die 30 Tage", windowSays("30 Tage"));
      assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
      assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
      const english = await lookWhen(tab, "Das Fenster ist auf Englisch", windowSays("30 days"));
      assertTranslated(english, german);
    });
  });

  describePages();
});
