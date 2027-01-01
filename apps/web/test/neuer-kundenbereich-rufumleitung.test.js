import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED } from "./neue-seite-im-browser.js";
import { NO_SHEET, WAYS_TO_CLOSE_WINDOW, WINDOW_OPEN, WINDOW_TEXTS, inPage, windowSays } from "./neuer-kundenbereich-blatt.js";
import {
  ANDROID, DESKTOP, EVERYTHING_IN_DOCUMENT, IPHONE, PHONE, SKIP, TAB_AND_CLOCK, account, answerStateWith, assertTranslated, cardSays, clickLanguage,
  comeBackAfterAMinute, dialLinks, lookWhen, openAccountTab, openPage, signedOut, startAccountSite, stopAccountSite, textIsShown, withTab,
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
const COPY = "Kopieren";
const EN_COPY = "Copy";
const EN_COPIED = "Copied";
const PHONE_HEIGHT = 844;
const SMALLEST_PHONE = { width: 320, height: PHONE_HEIGHT };
const SMALL_IPHONE = { width: 375, height: PHONE_HEIGHT };
const IPHONE_PRO = { width: 402, height: PHONE_HEIGHT };
const LARGEST_PHONE = { width: 440, height: PHONE_HEIGHT };
const SMALLEST_FONT_PX = 14;
const SMALLEST_TAP_PX = 44;
const UNTIL_THE_NEXT_LOOK_MS = 4000;
const LONGER_THAN_COPIED_STAYS_MS = 2000;
const ROUNDING_PX = 1;
const US_NUMBER = { number: "+14155550123", numberCountry: "US" };
const US_CODE = "**61*+14155550123**15#";
const GERMAN_NUMBER = { number: "+4915228817386", numberCountry: "DE" };
const GERMAN_CODE = "**61*+4915228817386**15#";
const GERMAN_PAGE = { lang: "de", opener: SHOW_CODE, copy: COPY, copied: COPIED };
const ENGLISH_PAGE = { lang: "en", opener: EN_SHOW_CODE, copy: EN_COPY, copied: EN_COPIED };
const EXPIRED = "Deine Anmeldung ist abgelaufen";
const HERMES_ANSWERS = /geht (er|Hermes) ran/;

const openerCalled = (name) => `shownButton(${JSON.stringify(name)}, { scope: shownCard() ?? document.createElement("aside") })`;
const OPENER = openerCalled(SHOW_CODE);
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

const windowButton = (name) => `shownButton(${JSON.stringify(name)}, { scope: document.querySelector("dialog[open]") })`;
const buttonBox = (name) => inPage(`boxOf(${windowButton(name)})`);
const codeIn = (code) => `[...document.querySelectorAll("dialog[open] *")].findLast((one) => isShown(one) && oneLine(one.textContent) === ${JSON.stringify(code)})`;
const codeBox = (code) => inPage(`boxOf(${codeIn(code)})`);
const buttonForFinger = (name) => inPage(`(() => {
  const button = ${windowButton(name)};
  button.scrollIntoView({ block: "center", behavior: "instant" });
  const { left, right, top, bottom, height } = boxOf(button);
  return { height, hit: button.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)) };
})()`);
const buttonSeenFromCode = (name, code) => inPage(`(() => {
  const button = boxOf(${windowButton(name)});
  const shownCode = boxOf(${codeIn(code)});
  return { right: button.left - shownCode.left, down: button.top - shownCode.top };
})()`);
const codeAsRead = (code) => inPage(`(() => {
  const holder = ${codeIn(code)};
  holder.scrollIntoView({ block: "center", behavior: "instant" });
  const range = document.createRange();
  range.selectNodeContents(holder);
  const lines = [...range.getClientRects()];
  const canBeSeen = (left, line) => holder.contains(document.elementFromPoint(left, (line.top + line.bottom) / 2));
  return {
    lines: new Set(lines.map(({ top }) => Math.round(top))).size,
    bothEndsVisible: lines.every((line) => canBeSeen(line.left + 1, line) && canBeSeen(line.right - 1, line)),
    fontPx: Number.parseFloat(getComputedStyle(holder).fontSize),
  };
})()`);
const SIDEWAYS_OVERHANG_PX = `Math.max(...[document.documentElement, ...document.querySelectorAll("dialog[open], dialog[open] *")]
  .filter((one) => one === document.documentElement || getComputedStyle(one).overflowX !== "visible")
  .map((one) => one.scrollWidth - one.clientWidth))`;

const allTexts = (seen) => seen.texts.join(" ");
const sentences = (texts) => texts.join(" ").split(/(?<=[.!?])\s/);
const customer = (options) => ({ language }) => account({ language, ...options });

async function withCustomer({ size, lang, userAgent, testuhr, beforeScripts = [], ...options }, check) {
  await withTab({ size, lang, userAgent, testuhr, reply: customer(options), beforeScripts: [TAB_AND_CLOCK, ...beforeScripts] }, async (tab) => {
    await openPage(tab);
    await check(tab);
  });
}

async function openForwardingWindow(tab, { opener = SHOW_CODE, code = CODE } = {}) {
  const button = openerCalled(opener);
  await tab.until(`In der Karte steht der Knopf „${opener}“`, inPage(`Boolean(${button})`));
  await tab.settle();
  await tab.clickOn(`„${opener}“`, inPage(button));
  await tab.until(`„${opener}“ öffnet ein Fenster mit dem Code`, windowSays(code));
}

async function withForwardingWindow({ opener, code, ...options }, check) {
  await withCustomer(options, async (tab) => {
    await openForwardingWindow(tab, { opener, code });
    await check(tab);
  });
}

const { onShared, describePages } = sharedPages(async ({ width, height, lang, opener, code, ...options }) => {
  const tab = await openAccountTab({ size: { width, height }, lang, reply: customer(options) });
  await openPage(tab);
  await openForwardingWindow(tab, { opener, code });
  return tab;
});

const onForwardingWindow = (name, check) =>
  onShared(name, { ...DESKTOP, lang: "de", opener: SHOW_CODE, code: CODE }, async (tab) => {
    if (!(await tab.evaluate(WINDOW_OPEN))) await openForwardingWindow(tab);
    await check(tab);
  });

async function atEachPhoneWidth(tab, look) {
  const seen = {};
  for (const phone of [SMALLEST_PHONE, SMALL_IPHONE, IPHONE_PRO, LARGEST_PHONE]) {
    await tab.resize(phone);
    seen[`${phone.width} px`] = await look();
  }
  return seen;
}

async function tapCopy(tab, { copy, copied }) {
  await tab.clickOn(`„${copy}“`, inPage(windowButton(copy)));
  await tab.until(`„${copied}“ steht auf dem Knopf`, inPage(`Boolean(${windowButton(copied)})`));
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
    await withCustomer({ numberStatus: "provisioning", testuhr: true }, async (tab) => {
      await tab.until("Die Zeile zum Handy steht in der Karte", cardSays("Noch keins"));
      answerStateWith(customer({ numberStatus: "active" }));
      await uhrVorstellen(tab, UNTIL_THE_NEXT_LOOK_MS);
      assert.ok(await tab.evaluate(cardSays(SHOW_CODE)), `Nach ${UNTIL_THE_NEXT_LOOK_MS} ms steht „${SHOW_CODE}“ noch nicht in der Karte`);
      await openForwardingWindow(tab);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });
}

function windowTests() {
  onForwardingWindow(`Das Fenster heißt „${TITLE}“ und nennt den Code, den Weg zum Ausschalten und Gebühren für das Ausland`, async (tab) => {
    const texts = await tab.evaluate(WINDOW_TEXTS);
    assert.deepEqual(texts.filter((text) => text === TITLE), [TITLE], "Die Überschrift steht nicht genau einmal im Fenster");
    assert.ok(texts.includes(CODE), `Der Code steht nicht für sich da (gesehen: ${texts.join(" | ")})`);
    assert.ok(texts.join(" ").includes(SWITCH_OFF_CODE), `„${SWITCH_OFF_CODE}“ fehlt (gesehen: ${texts.join(" | ")})`);
    assert.ok(sentences(texts).some((one) => /Ausland/i.test(one) && /Gebühr/i.test(one)), "Der Hinweis fehlt, dass der eigene Anbieter Gebühren für das Ausland berechnen kann");
  });

  for (const [way, close] of WAYS_TO_CLOSE_WINDOW) {
    onForwardingWindow(`Das Fenster schließt durch ${way}. Danach steht der Fokus auf „${SHOW_CODE}“, und es lässt sich wieder öffnen`, async (tab) => {
      await tab.settle();
      await close(tab);
      await tab.until("Das Fenster ist zu", NO_SHEET);
      assert.ok(await tab.evaluate(OPENER_FOCUSED), `Der Fokus steht nicht auf „${SHOW_CODE}“`);
      await openForwardingWindow(tab);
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

function smallPhoneTests() {
  for (const [numbers, hermesNumber, code, page] of [
    ["US-Nummer", US_NUMBER, US_CODE, GERMAN_PAGE],
    ["US-Nummer", US_NUMBER, US_CODE, ENGLISH_PAGE],
    ["Deutsche Nummer", GERMAN_NUMBER, GERMAN_CODE, GERMAN_PAGE],
    ["Deutsche Nummer", GERMAN_NUMBER, GERMAN_CODE, ENGLISH_PAGE],
  ]) {
    const { lang, opener, copy } = page;
    const view = { ...SMALLEST_PHONE, ...hermesNumber, code, lang, opener };

    onShared(`${numbers} (${lang}): Auf jedem Handy steht der Code in einer Zeile, ganz zu sehen und groß genug zum Ablesen`, view, async (tab) => {
      const seen = await atEachPhoneWidth(tab, () => tab.evaluate(codeAsRead(code)));
      const each = (value) => Object.fromEntries(Object.entries(seen).map(([width, read]) => [width, value(read)]));
      assert.deepEqual(each(({ lines }) => lines), { "320 px": 1, "375 px": 1, "402 px": 1, "440 px": 1 }, `Zeilen, auf die sich ${code} je Handybreite verteilt`);
      assert.deepEqual(each(({ bothEndsVisible }) => bothEndsVisible), { "320 px": true, "375 px": true, "402 px": true, "440 px": true }, `Anfang und Ende von ${code} sind je Handybreite zu sehen`);
      assert.ok(Object.values(seen).every(({ fontPx }) => fontPx >= SMALLEST_FONT_PX), `Die Schrift ist kleiner als ${SMALLEST_FONT_PX} px: ${JSON.stringify(each(({ fontPx }) => fontPx))}`);
    });

    onShared(`${numbers} (${lang}): Auf keinem Handy lassen sich Fenster oder Seite zur Seite schieben`, view, async (tab) => {
      const overhang = await atEachPhoneWidth(tab, () => tab.evaluate(SIDEWAYS_OVERHANG_PX));
      assert.deepEqual(overhang, { "320 px": 0, "375 px": 0, "402 px": 0, "440 px": 0 }, "So viele Pixel ragen je Handybreite zur Seite hinaus");
    });

    onShared(`${numbers} (${lang}): Auf jedem Handy ist „${copy}“ hoch genug für den Finger, und nichts liegt darüber`, view, async (tab) => {
      const seen = await atEachPhoneWidth(tab, () => tab.evaluate(buttonForFinger(copy)));
      const hits = Object.fromEntries(Object.entries(seen).map(([width, { hit }]) => [width, hit]));
      assert.deepEqual(hits, { "320 px": true, "375 px": true, "402 px": true, "440 px": true }, `Ein Tipp in die Mitte trifft je Handybreite „${copy}“`);
      assert.ok(Object.values(seen).every(({ height }) => height >= SMALLEST_TAP_PX), `„${copy}“ ist niedriger als ${SMALLEST_TAP_PX} px: ${JSON.stringify(seen)}`);
    });
  }

  for (const [numbers, hermesNumber, code, page] of [
    ["US-Nummer", US_NUMBER, US_CODE, GERMAN_PAGE],
    ["Deutsche Nummer", GERMAN_NUMBER, GERMAN_CODE, ENGLISH_PAGE],
  ]) {
    const { lang, opener, copy, copied } = page;
    test(`${numbers} (${lang}): Der Knopf bleibt beim Tippen an seinem Platz beim Code, auch wenn „${copied}“ statt „${copy}“ darauf steht. Kopiert ist genau der angezeigte Code, und kurz danach steht wieder „${copy}“ darauf`, async () => {
      const options = { ...hermesNumber, code, lang, opener, size: IPHONE_PRO, testuhr: true, beforeScripts: [CLIPBOARD_ALLOWED] };
      await withForwardingWindow(options, async (tab) => {
        const before = await tab.evaluate(buttonSeenFromCode(copy, code));
        await tapCopy(tab, page);
        const after = await tab.evaluate(buttonSeenFromCode(copied, code));
        const moved = { right: after.right - before.right, down: after.down - before.down };
        assert.ok(Math.abs(moved.right) <= ROUNDING_PX && Math.abs(moved.down) <= ROUNDING_PX, `Der Knopf ist gegenüber dem Code um ${moved.right} px nach rechts und ${moved.down} px nach unten gesprungen`);
        assert.deepEqual(await tab.evaluate("window.__kopiert"), [code], "In der Zwischenablage liegt etwas anderes als der angezeigte Code");

        await uhrVorstellen(tab, LONGER_THAN_COPIED_STAYS_MS);
        assert.ok(await tab.evaluate(inPage(`Boolean(${windowButton(copy)})`)), `${LONGER_THAN_COPIED_STAYS_MS} ms nach dem Tippen steht nicht wieder „${copy}“ auf dem Knopf`);
      });
    });
  }

  test(`Am Rechner steht „${COPY}“ neben dem Code, nicht darunter`, async () => {
    await withForwardingWindow({ size: DESKTOP }, async (tab) => {
      const code = await tab.evaluate(codeBox(CODE));
      const button = await tab.evaluate(buttonBox(COPY));
      assert.ok(button.left >= code.right, `Der Knopf beginnt bei ${button.left} px, der Code endet erst bei ${code.right} px`);
      assert.ok(button.top < code.bottom && button.bottom > code.top, `Der Knopf steht von ${button.top} bis ${button.bottom} px, der Code von ${code.top} bis ${code.bottom} px`);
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
  before(startAccountSite);
  after(stopAccountSite);

  cardTests();
  windowTests();
  copyTests();
  smallPhoneTests();
  deviceTests();
  languageTests();
  describePages();
});
