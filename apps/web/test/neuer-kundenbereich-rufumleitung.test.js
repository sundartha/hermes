import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED } from "./neue-seite-im-browser.js";
import { NO_SHEET, WAYS_TO_CLOSE_WINDOW, WINDOW_OPEN, WINDOW_TEXTS, inPage, windowSays } from "./neuer-kundenbereich-blatt.js";
import {
  ANDROID, DESKTOP, EVERYTHING_IN_DOCUMENT, IPHONE, PHONE, SKIP, TAB_AND_CLOCK, account, answerStateWith, assertTranslated, cardSays, clickLanguage,
  comeBackAfterAMinute, dialLinks, lookWhen, openPage, signedOut, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const TITLE = "Wenn du nicht rangehst";
const VALUE = "Auf Hermes umleiten";
const SHOW_CODE = "Code zeigen";
const EN_TITLE = "When you don’t pick up";
const EN_VALUE = "Forward to Hermes";
const EN_SHOW_CODE = "Show code";

const CODE = "**61*+14155550123**15#";
const CODE_WITHOUT_END = "**61*+14155550123";
const SWITCH_OFF_CODE = "##61#";
const DIAL_TARGET = "tel:**61*+14155550123**15%23";
const SET_UP_HERE = "Auf diesem Handy einrichten";
const COPIED = "Kopiert";
const PHONE_CONNECTED = "+43 660 ••• 21";
const EXPIRED = "Deine Anmeldung ist abgelaufen";
const HERMES_ANSWERS = /geht (er|Hermes) ran/;

const OPENER = `shownButton(${JSON.stringify(SHOW_CODE)}, { scope: shownCard() ?? document.createElement("aside") })`;
const OPENER_SHOWN = inPage(`Boolean(${OPENER})`);
const OPENER_FOCUSED = inPage(`Boolean(${OPENER}) && ${OPENER} === document.activeElement`);
const cardTextsBetween = (first, last) => inPage(`(() => {
  const texts = shownTexts(shownCard());
  return texts.slice(texts.indexOf(${JSON.stringify(first)}), texts.indexOf(${JSON.stringify(last)}) + 1);
})()`);
const cardTextsFrom = (first) => inPage(`(() => {
  const texts = shownTexts(shownCard());
  return texts.slice(texts.indexOf(${JSON.stringify(first)}));
})()`);
const CLICK_COPY_CODE = inPage(`(() => {
  const copyButton = (holder) => [...holder.querySelectorAll("button")].find((button) => isShown(button) && /kopieren/i.test(button.textContent));
  let holder = [...document.querySelectorAll("dialog[open] *")].findLast((one) => isShown(one) && oneLine(one.textContent) === ${JSON.stringify(CODE)});
  while (holder && !copyButton(holder)) holder = holder.parentElement;
  copyButton(holder).click();
})()`);

const allTexts = (seen) => seen.texts.join(" ");
const sentences = (texts) => texts.join(" ").split(/(?<=[.!?])\s/);
const customer = (options) => ({ language }) => account({ language, ...options });

async function withCustomer({ size, lang, userAgent, beforeScripts = [], ...options }, check) {
  await withTab({ size, lang, userAgent, reply: customer(options), beforeScripts: [TAB_AND_CLOCK, ...beforeScripts] }, async (tab) => {
    await openPage(tab);
    await check(tab);
  });
}

async function openForwardingWindow(tab) {
  await tab.until(`In der Karte steht der Knopf „${SHOW_CODE}“`, OPENER_SHOWN);
  await tab.settle();
  await tab.clickOn(`„${SHOW_CODE}“`, inPage(OPENER));
  await tab.until(`„${SHOW_CODE}“ öffnet ein Fenster mit dem Code`, windowSays(CODE));
}

async function withForwardingWindow(options, check) {
  await withCustomer(options, async (tab) => {
    await openForwardingWindow(tab);
    await check(tab);
  });
}

function cardTests() {
  const german = [TITLE, VALUE, SHOW_CODE];
  const english = [EN_TITLE, EN_VALUE, EN_SHOW_CODE];
  const notConnected = ["Dein Handy", "Noch keins", "Verbinden"];
  const connected = ["Dein Handy", PHONE_CONNECTED, "Ändern"];
  for (const [who, options, phoneRow, row, nextTitle] of [
    ["Am Handy, eigenes Handy nicht verbunden", { size: PHONE }, notConnected, german, "Abo"],
    ["Am Rechner, eigenes Handy nicht verbunden", { size: DESKTOP }, notConnected, german, "Abo"],
    ["Am Handy, eigenes Handy verbunden", { size: PHONE, privateNumber: PHONE_CONNECTED }, connected, german, "Abo"],
    ["Am Rechner, eigenes Handy verbunden", { size: DESKTOP, privateNumber: PHONE_CONNECTED }, connected, german, "Abo"],
    ["Auf Englisch", { lang: "en", privateNumber: PHONE_CONNECTED }, ["Your phone", PHONE_CONNECTED, "Change"], english, "Subscription"],
  ]) {
    test(`${who}: Auf das Handy folgt in der Karte das Abo, darunter steht „${row.join(" | ")}“, der Code selbst noch nicht`, async () => {
      await withCustomer(options, async (tab) => {
        const [phoneTitle, phoneValue] = phoneRow;
        const seen = await lookWhen(tab, `In der Karte steht „${phoneValue}“`, cardSays(phoneValue));
        assert.deepEqual(await tab.evaluate(cardTextsBetween(phoneTitle, nextTitle)), [...phoneRow, nextTitle]);
        const fromSubscription = await tab.evaluate(cardTextsFrom(nextTitle));
        const start = fromSubscription.indexOf(row[0]);
        assert.notEqual(start, -1, `Nach „${nextTitle}“ fehlt „${row[0]}“ (gesehen: ${fromSubscription.join(" | ")})`);
        assert.deepEqual(fromSubscription.slice(start, start + row.length), row);
        assert.ok(!allTexts(seen).includes(CODE_WITHOUT_END), "Der Code steht schon auf der Seite, bevor der Kunde ihn öffnet");
      });
    });
  }

  for (const numberStatus of ["provisioning", "failed", "none"]) {
    test(`Ohne aktive Hermes-Nummer (${numberStatus}) gibt es keinen Code: Die Zeile „${TITLE}“ fehlt`, async () => {
      await withCustomer({ numberStatus }, async (tab) => {
        await tab.until("Die Zeile zum Handy steht in der Karte", cardSays("Noch keins"));
        assert.equal(await tab.evaluate(cardSays(TITLE)), false, `„${TITLE}“ steht in der Karte`);
      });
    });
  }

  test(`Trifft die Hermes-Nummer ein, erscheint die Zeile ohne Neuladen, und „${SHOW_CODE}“ zeigt den Code`, async () => {
    await withCustomer({ numberStatus: "provisioning" }, async (tab) => {
      await tab.until("Die Zeile zum Handy steht in der Karte", cardSays("Noch keins"));
      answerStateWith(customer({ numberStatus: "active" }));
      await openForwardingWindow(tab);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });
}

function windowTests() {
  test(`Das Fenster heißt „${TITLE}“ und nennt den Code, den Weg zum Ausschalten und Gebühren für das Ausland`, async () => {
    await withForwardingWindow({}, async (tab) => {
      const texts = await tab.evaluate(WINDOW_TEXTS);
      assert.deepEqual(texts.filter((text) => text === TITLE), [TITLE], "Die Überschrift steht nicht genau einmal im Fenster");
      assert.ok(texts.includes(CODE), `Der Code steht nicht für sich da (gesehen: ${texts.join(" | ")})`);
      assert.ok(texts.join(" ").includes(SWITCH_OFF_CODE), `„${SWITCH_OFF_CODE}“ fehlt (gesehen: ${texts.join(" | ")})`);
      assert.ok(sentences(texts).some((one) => /Ausland/i.test(one) && /Gebühr/i.test(one)), "Der Hinweis fehlt, dass der eigene Anbieter Gebühren für das Ausland berechnen kann");
    });
  });

  for (const [way, close] of WAYS_TO_CLOSE_WINDOW) {
    test(`Das Fenster schließt durch ${way}. Danach steht der Fokus auf „${SHOW_CODE}“, und es lässt sich wieder öffnen`, async () => {
      await withForwardingWindow({}, async (tab) => {
        await tab.settle();
        await close(tab);
        await tab.until("Das Fenster ist zu", NO_SHEET);
        assert.ok(await tab.evaluate(OPENER_FOCUSED), `Der Fokus steht nicht auf „${SHOW_CODE}“`);
        await openForwardingWindow(tab);
      });
    });
  }

  test("Läuft die Anmeldung ab, während das Fenster offen ist, geht es zu, und der Code steht auch unsichtbar nicht mehr im Dokument", async () => {
    await withForwardingWindow({ size: PHONE, userAgent: ANDROID }, async (tab) => {
      answerStateWith(signedOut);
      await comeBackAfterAMinute(tab);
      const seen = await lookWhen(tab, `„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
      assert.equal(await tab.evaluate(WINDOW_OPEN), false, "Das Fenster liegt noch über der Anmeldung");
      assert.ok(!(await tab.evaluate(EVERYTHING_IN_DOCUMENT)).includes(CODE_WITHOUT_END), "Der Code steht noch im Dokument");
      assert.ok(!allTexts(seen).includes(TITLE), "Die Zeile zur Rufumleitung ist ohne Anmeldung noch zu sehen");
    });
  });

  for (const [name, options] of [["eine Zahlung offen ist", { zustand: "zahlung_offen" }], ["die Gesprächszeit aufgebraucht ist", { remainingMinutes: 0 }]]) {
    test(`Geht niemand ran, weil ${name}, verspricht auch die Rufumleitung nichts anderes. Ausschalten lässt sie sich weiter`, async () => {
      await withForwardingWindow(options, async (tab) => {
        const texts = (await tab.evaluate(WINDOW_TEXTS)).join(" ");
        assert.doesNotMatch(texts, HERMES_ANSWERS);
        assert.match(texts, /niemand ran/, "Bei der Rufumleitung steht nicht, dass gerade niemand rangeht");
        assert.ok(texts.includes(SWITCH_OFF_CODE), `${SWITCH_OFF_CODE} zum Ausschalten fehlt`);
        answerStateWith(customer());
        await comeBackAfterAMinute(tab);
        await tab.until("Sobald wieder jemand rangeht, sagt es auch die Rufumleitung", `${HERMES_ANSWERS}.test(${WINDOW_TEXTS}.join(" "))`);
      });
    });
  }

  for (const [lang, opener, abroad, fee] of [["de", SHOW_CODE, /Ausland/i, /Gebühr/i], ["en", EN_SHOW_CODE, /abroad/i, /charge|fee/i]]) {
    test(`Wer eine kanadische Nummer hat, liest nirgends, es sei eine US-Nummer. Der Hinweis auf Gebühren für das Ausland bleibt (${lang})`, async () => {
      await withCustomer({ lang, numberCountry: "CA" }, async (tab) => {
        const button = `shownButton(${JSON.stringify(opener)})`;
        await tab.until(`„${opener}“ steht da`, inPage(`Boolean(${button})`));
        await tab.clickOn(`„${opener}“`, inPage(button));
        const seen = await lookWhen(tab, "Der Code steht im Fenster", windowSays(CODE));
        assert.deepEqual(seen.texts.filter((text) => /\bUSA?\b/.test(text)), [], "Die Seite nennt bei einer kanadischen Nummer die USA");
        assert.ok(sentences(seen.texts).some((one) => abroad.test(one) && fee.test(one)), "Der Hinweis fehlt, dass der eigene Anbieter Gebühren für das Ausland berechnen kann");
      });
    });
  }
}

function copyTests() {
  test("Kopieren legt den ganzen Code in die Zwischenablage und sagt „Kopiert“", async () => {
    await withForwardingWindow({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await tab.evaluate(CLICK_COPY_CODE);
      await tab.until(`„${COPIED}“ steht da`, windowSays(COPIED));
      assert.deepEqual(await tab.evaluate("window.__kopiert"), [CODE]);
    });
  });

  test("Verweigert der Browser das Kopieren, ist der Code markiert, und die Seite sagt das statt „Kopiert“", async () => {
    await withForwardingWindow({ beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await tab.evaluate(CLICK_COPY_CODE);
      const seen = await lookWhen(tab, "Die Seite sagt, dass der Code markiert ist", `/Code[^.]*markiert/i.test(${WINDOW_TEXTS}.join(" "))`);
      assert.ok(!allTexts(seen).includes(COPIED), "Die Seite sagt „Kopiert“, obwohl nichts kopiert wurde");
      assert.equal(await tab.evaluate("String(getSelection()).trim()"), CODE, "Der Code ist nicht markiert");
    });
  });
}

function deviceTests() {
  test("Android: „Auf diesem Handy einrichten“ öffnet die Telefon-App mit dem vollständigen Code", async () => {
    await withForwardingWindow({ size: PHONE, userAgent: ANDROID }, async (tab) => {
      const seen = await lookWhen(tab, `„${SET_UP_HERE}“ steht da`, windowSays(SET_UP_HERE));
      assert.deepEqual(dialLinks(seen), [{ text: SET_UP_HERE, href: DIAL_TARGET }]);
    });
  });

  test("iPhone: Statt des Knopfs, den Apple nicht wählen lässt, steht da, dass man den Code in der Telefon-App einfügt und anruft", async () => {
    await withForwardingWindow({ size: PHONE, userAgent: IPHONE }, async (tab) => {
      const seen = await lookWhen(tab, "Der Code steht da", windowSays(CODE));
      assert.deepEqual(dialLinks(seen), []);
      assert.ok(!allTexts(seen).includes(SET_UP_HERE), `„${SET_UP_HERE}“ steht da, geht auf dem iPhone aber nicht`);
      const explained = sentences(seen.texts).some((one) => /Telefon-App/.test(one) && /füg/i.test(one) && /\bruf|anruf|wähl/i.test(one));
      assert.ok(explained, `Kein Satz sagt, dass man den Code in der Telefon-App einfügt und anruft (gesehen: ${seen.texts.join(" | ")})`);
    });
  });

  test("Am Computer bietet die Seite nicht an, etwas „auf diesem Handy“ einzurichten", async () => {
    await withForwardingWindow({ size: DESKTOP }, async (tab) => {
      const seen = await lookWhen(tab, "Der Code steht da", windowSays(CODE));
      assert.deepEqual(dialLinks(seen), []);
      assert.ok(!allTexts(seen).includes(SET_UP_HERE), `„${SET_UP_HERE}“ steht am Computer da`);
    });
  });
}

function languageTests() {
  for (const [name, options] of [
    ["Hermes geht ran", { size: DESKTOP }],
    ["Niemand geht ran", { size: PHONE, zustand: "zahlung_offen" }],
    ["Android", { size: PHONE, userAgent: ANDROID }],
    ["iPhone", { size: PHONE, userAgent: IPHONE }],
  ]) {
    test(`${name}: EN schaltet in der Karte und im offenen Fenster jeden Text um`, async () => {
      await withForwardingWindow(options, async (tab) => {
        const german = await lookWhen(tab, "Der Code steht da", windowSays(CODE));
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
        assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
        const english = await lookWhen(tab, `Das Fenster heißt „${EN_TITLE}“`, windowSays(EN_TITLE));
        assert.ok(allTexts(english).includes(EN_SHOW_CODE), `In der Karte fehlt „${EN_SHOW_CODE}“`);
        assertTranslated(english, german);
      });
    });
  }
}

describe("Neuer Kundenbereich /app: Code für die Rufumleitung auf Hermes", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-rufumleitung-"));
  after(stopAccountSite);

  cardTests();
  windowTests();
  copyTests();
  deviceTests();
  languageTests();
});
