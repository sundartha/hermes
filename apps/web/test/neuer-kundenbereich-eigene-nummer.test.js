import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED } from "./neue-seite-im-browser.js";
import { NO_SHEET, WAYS_TO_CLOSE_WINDOW, tapClose } from "./neuer-kundenbereich-blatt.js";
import {
  CALLER_HIDDEN, DESKTOP, IN_PAGE, LEAVE_TAB, LOGIN_TARGET, NUMBER_SHOWN, PHONE, RETURN_TO_TAB, SKIP, TAB_AND_CLOCK, WAITING_FOR_CALL, account,
  answerPhoneWith, answerStateWith, assertTranslated, callerSeen, clickLanguage, comeBackAfterAMinute, json, linkIsShown, lookWhen, noConnection, openPage,
  phoneRequests, serverError, signedOut, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const CONNECT = "Mein Handy verbinden";
const YES = "Ja, das bin ich";
const NO = "Nein, nochmal";
const CHANGE = "Ändern";
const REMOVE = "Entfernen";
const AGAIN = "Nochmal";
const EXPIRED = "Deine Anmeldung ist abgelaufen";

const CALLER = "+4915112345623";
const CALLER_DIGITS = "15112345623";
const OTHER_CALLER = "+436601234521";
const MASKED = "+49 151 ••• 23";
const MASKED_BEFORE = "+43 660 ••• 21";
const CALL_TARGET = "tel:+14155550123";

const TITLE = "Deine eigene Nummer";
const INTRO = "Damit Hermes dich erkennt, wenn ihr telefoniert.";
const CALL_NOW = "Ruf jetzt Hermes an. Es ertönt kurz das Besetztzeichen, das ist richtig so. Du hast 10 Minuten.";
const CALL_BUTTON = `${NUMBER_SHOWN} anrufen`;
const WAS_HIDDEN = "Deine Nummer war unterdrückt. Schalte sie ein und ruf nochmal an.";
const TIME_IS_UP = "Die Zeit ist um.";
const IS_IT_YOURS = "Ist das deine Nummer?";
const recognizesAt = (number) => `Hermes erkennt dich an ${number}, wenn er dich anruft und wenn du ihn anrufst.`;
const DID_NOT_WORK = "Das hat nicht geklappt. Bitte versuch es noch einmal.";
const REMOVED = "Entfernt. Hermes stellt sich dir wieder vor wie jedem anderen.";
const NOT_REMOVED = "Das Entfernen hat nicht geklappt. Bitte versuch es noch einmal.";

const NOT_CONNECTED_VIEW = [TITLE, INTRO, CONNECT];
const WAITING_AT_COMPUTER = [TITLE, CALL_NOW, NUMBER_SHOWN];
const WAITING_ON_PHONE = [TITLE, CALL_NOW, CALL_BUTTON];
const HIDDEN_AT_COMPUTER = [TITLE, WAS_HIDDEN, NUMBER_SHOWN];
const HIDDEN_ON_PHONE = [TITLE, WAS_HIDDEN, CALL_BUTTON];
const EXPIRED_VIEW = [TITLE, TIME_IS_UP, AGAIN];
const SEEN_VIEW = [TITLE, IS_IT_YOURS, CALLER, YES, NO];
const connectedView = (number) => [TITLE, recognizesAt(number), CHANGE, REMOVE];

const PHONE_TITLE = "Dein Handy";
const NO_PHONE_YET = "Noch keins";
const CONNECT_IN_CARD = "Verbinden";

const FORWARDING = "Wenn du nicht rangehst";
const CODE = "**61*+14155550123**15#";
const CODE_START = "**61*";
const SWITCH_OFF_CODE = "##61#";
const DIAL_TARGET = "tel:**61*+14155550123**15%23";
const SET_UP_HERE = "Auf diesem Handy einrichten";
const COPIED = "Kopiert";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const HTTP_UNAVAILABLE = 503;
const SHORT_WAIT_MS = 400;
const LONGEST_WAIT_MS = 5000;
const CHECK_EVERY_MS = 25;

const storageDown = () => json(HTTP_UNAVAILABLE, { error: "private_number_not_saved" });
const notConfirmed = () => json(HTTP_CONFLICT, { error: "private_number_not_confirmed" });
const noActiveNumber = () => json(HTTP_CONFLICT, { error: "no_active_number" });

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inPage = (expression) => `(() => { ${IN_PAGE}; return ${expression}; })()`;
const EVERYTHING_IN_DOCUMENT = `[document.body.outerHTML, ...[...document.querySelectorAll("input, textarea")].map((one) => one.value)].join(" | ")`;
const WINDOW = `document.querySelector("dialog[open]")`;
const windowMatches = (pattern) => inPage(`${pattern}.test((openSheet()?.texts ?? []).join(" "))`);
const windowSays = (text) => inPage(`(openSheet()?.texts ?? []).join(" ").includes(${JSON.stringify(text)})`);
const dialogButton = (label) => inPage(`shownButton(${JSON.stringify(label)}, { scope: ${WINDOW} })`);
const buttonShown = (label) => `Boolean(${WINDOW} && ${dialogButton(label)})`;
const buttonFocused = (label) => `${buttonShown(label)} && ${dialogButton(label)} === document.activeElement`;
const OWN_NUMBER = `[...document.querySelectorAll("dialog[open] section")].find((one) => isShown(one) && /Deine eigene Nummer|Your own number/.test(one.innerText))`;
const OWN_NUMBER_TEXT = inPage(`oneLine(${OWN_NUMBER}?.innerText ?? "")`);
const INPUT_SHOWN = inPage(`[...${WINDOW}.querySelectorAll("input, textarea")].some(isShown)`);
const ANNOUNCED = inPage(`oneLine([...document.querySelectorAll('dialog[open] [aria-live="polite"]')].filter(isShown).map((one) => one.innerText).join(" "))`);
const CLICK_EVERY_BUTTON = inPage(`${OWN_NUMBER}.querySelectorAll("button").forEach((button) => button.click())`);
const inPhoneRow = (expression) => inPage(`(() => {
  const row = [...document.querySelectorAll("aside *")].findLast((one) => isShown(one) && /Dein Handy|Your phone/.test(one.textContent) && one.querySelector("button"));
  const opener = row && [...row.querySelectorAll("button")].find(isShown);
  return ${expression};
})()`);
const PHONE_ROW = inPhoneRow(`row ? shownTexts(row).join(" ") : null`);
const OPENER_SHOWN = inPhoneRow("Boolean(opener)");
const OPENER_FOCUSED = inPhoneRow("Boolean(opener) && opener === document.activeElement");
const CLICK_OPENER = inPhoneRow("opener.click()");
const WINDOW_OPEN = inPage("Boolean(openSheet())");
const CLICK_COPY_CODE = inPage(`(() => {
  const copyButton = (holder) => [...holder.querySelectorAll("button")].find((button) => isShown(button) && /kopieren/i.test(button.textContent));
  let holder = [...document.querySelectorAll("dialog[open] *")].findLast((one) => isShown(one) && oneLine(one.textContent) === ${JSON.stringify(CODE)});
  while (holder && !copyButton(holder)) holder = holder.parentElement;
  copyButton(holder).click();
})()`);

const FORWARDING_TEXTS = inPage(`shownTexts([...document.querySelectorAll("section")].find((one) => isShown(one) && one.innerText.includes(${JSON.stringify(FORWARDING)})))`);
const HERMES_ANSWERS = /geht (er|Hermes) ran/;
const allTexts = (seen) => seen.texts.join(" ");
const sentences = (seen) => allTexts(seen).split(/(?<=[.!?])\s/);
const dialLinks = (seen) => seen.links.filter(({ href }) => href.startsWith("tel:"));
const callLinks = (seen) => dialLinks(seen).filter(({ href }) => href !== DIAL_TARGET).map(({ text, href }) => ({ text, href }));

function customer({ privateNumber = null, handyFenster = null, ...options } = {}) {
  const now = { privateNumber, handyFenster, ...options };
  return {
    state: ({ language } = {}) => account({ language, ...now }),
    changes: (next) => Object.assign(now, next),
    phone: {
      connect() {
        now.handyFenster = WAITING_FOR_CALL;
        return json(HTTP_OK, { ok: true });
      },
      confirm(sent) {
        if (now.handyFenster?.nummer !== sent.privateNumber) return notConfirmed();
        Object.assign(now, { privateNumber: MASKED, handyFenster: null });
        return json(HTTP_OK, { ok: true, privateNumber: MASKED });
      },
      remove() {
        Object.assign(now, { privateNumber: null, handyFenster: null });
        return json(HTTP_OK, { ok: true, hasPrivateNumber: false });
      },
    },
  };
}

async function openPhoneWindow(tab) {
  await tab.until(`In der Karte steht die Zeile „${PHONE_TITLE}“ mit einem Knopf`, OPENER_SHOWN);
  await tab.evaluate(CLICK_OPENER);
  await tab.until(`Das Fenster „${PHONE_TITLE}“ ist offen`, WINDOW_OPEN);
}

async function closeWindow(tab) {
  await tab.settle();
  await tapClose(tab);
  await tab.until("Das Fenster ist zu", NO_SHEET);
}

async function assertPhoneRow(tab, { says, button, not = [] }) {
  const row = await tab.evaluate(PHONE_ROW);
  assert.ok(row, `In der Karte fehlt die Zeile „${PHONE_TITLE}“`);
  for (const text of [PHONE_TITLE, says, button].filter(Boolean)) assert.ok(row.includes(text), `In der Karte fehlt „${text}“ (gesehen: ${row})`);
  for (const text of not) assert.ok(!row.includes(text), `In der Karte steht noch „${text}“ (gesehen: ${row})`);
}

async function withCustomer({ phone = () => ({}), size, lang, userAgent, beforeScripts = [], openWindow = true, ...options }, check) {
  const server = customer(options);
  await withTab({ size, lang, userAgent, reply: server.state, beforeScripts: [TAB_AND_CLOCK, ...beforeScripts] }, async (tab) => {
    answerPhoneWith({ ...server.phone, ...phone(server) });
    await openPage(tab);
    if (openWindow) await openPhoneWindow(tab);
    await check(tab, server);
  });
}

function compare(text, parts) {
  const missing = [];
  let tooMuch = text;
  for (const part of parts.toSorted((one, other) => other.length - one.length)) {
    if (!tooMuch.includes(part)) missing.push(part);
    tooMuch = tooMuch.replace(part, "").trim();
  }
  return { missing, tooMuch };
}

async function showsExactly(tab, parts) {
  const end = Date.now() + LONGEST_WAIT_MS;
  const everythingRight = { missing: [], tooMuch: "" };
  let text = await tab.evaluate(OWN_NUMBER_TEXT);
  while (!isDeepStrictEqual(compare(text, parts), everythingRight) && Date.now() < end) {
    await pause(CHECK_EVERY_MS);
    text = await tab.evaluate(OWN_NUMBER_TEXT);
  }
  assert.deepEqual(compare(text, parts), everythingRight, `Im Fenster „${PHONE_TITLE}“ steht: „${text}“. Erwartet: „${parts.join(" | ")}“`);
}

async function press(tab, label) {
  await tab.until(`Der Knopf „${label}“ steht da`, buttonShown(label));
  await tab.evaluate(`${dialogButton(label)}.click()`);
}

async function pressWithKeyboard(tab, label) {
  await tab.until(`Der Knopf „${label}“ steht da`, buttonShown(label));
  await tab.evaluate(`${dialogButton(label)}.focus()`);
  await tab.press("Enter");
}

async function comeBackAfter(tab, server, changes) {
  await tab.evaluate(LEAVE_TAB);
  server.changes(changes);
  await tab.evaluate(RETURN_TO_TAB);
}

const comeBackFromCall = (tab, server, caller) => comeBackAfter(tab, server, { handyFenster: callerSeen(caller) });
const comeBackAfterTimeIsUp = (tab, server) => comeBackAfter(tab, server, { handyFenster: null });

async function untilRequested(count) {
  const end = Date.now() + LONGEST_WAIT_MS;
  while (phoneRequests().length < count) {
    assert.ok(Date.now() < end, "Die Seite hat nichts an den Server geschickt");
    await pause(CHECK_EVERY_MS);
  }
}

async function assertFullNumberNowhere(tab) {
  const everything = (await tab.evaluate(EVERYTHING_IN_DOCUMENT)).replace(/\s/g, "");
  assert.ok(!everything.includes(CALLER_DIGITS), "Die volle eigene Nummer steht noch im Dokument");
}

function cardTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Ohne eigene Nummer sagt die Karte „${NO_PHONE_YET}“. „${CONNECT_IN_CARD}“ öffnet das Fenster mit „${CONNECT}“ und der Rufumleitung, ohne Eingabefeld`, async () => {
      await withCustomer({ size, openWindow: false }, async (tab) => {
        const before = await lookWhen(tab, "Die Zeile zum Handy steht in der Karte", OPENER_SHOWN);
        await assertPhoneRow(tab, { says: NO_PHONE_YET, button: CONNECT_IN_CARD, not: [CHANGE] });
        assert.ok(!allTexts(before).includes(CODE_START), "Der Code steht schon außerhalb des Fensters auf der Seite");
        await openPhoneWindow(tab);
        await lookWhen(tab, "Das Fenster nennt den Code", windowSays(CODE));
        await showsExactly(tab, NOT_CONNECTED_VIEW);
        assert.equal(await tab.evaluate(INPUT_SHOWN), false, "Im Fenster lässt sich noch etwas eintippen");
      });
    });
  }

  test(`Mit eigener Nummer zeigt die Karte sie gekürzt, und „${CHANGE}“ öffnet das Fenster mit „${CHANGE}“ und „${REMOVE}“`, async () => {
    await withCustomer({ privateNumber: MASKED_BEFORE, openWindow: false }, async (tab) => {
      await tab.until("Die Zeile zum Handy steht in der Karte", OPENER_SHOWN);
      await assertPhoneRow(tab, { says: MASKED_BEFORE, button: CHANGE, not: [NO_PHONE_YET, CONNECT_IN_CARD] });
      await openPhoneWindow(tab);
      await showsExactly(tab, connectedView(MASKED_BEFORE));
    });
  });

  for (const [way, close] of WAYS_TO_CLOSE_WINDOW) {
    test(`Das Fenster schließt durch ${way}. Danach steht der Fokus auf dem Knopf in der Karte, und es lässt sich wieder öffnen`, async () => {
      await withCustomer({}, async (tab) => {
        await tab.settle();
        await close(tab);
        await tab.until("Das Fenster ist zu", NO_SHEET);
        assert.ok(await tab.evaluate(OPENER_FOCUSED), "Der Fokus steht nicht auf dem Knopf in der Karte");
        await openPhoneWindow(tab);
        await tab.until(`„${CONNECT}“ steht wieder da`, buttonShown(CONNECT));
      });
    });
  }

  test("Nach dem OK und Schließen steht die gekürzte Nummer in der Karte, und der Fokus auf „Ändern“", async () => {
    await withCustomer({ handyFenster: callerSeen(CALLER) }, async (tab) => {
      await press(tab, YES);
      await showsExactly(tab, connectedView(MASKED));
      await closeWindow(tab);
      await assertPhoneRow(tab, { says: MASKED, button: CHANGE, not: [NO_PHONE_YET, CONNECT_IN_CARD] });
      assert.ok(await tab.evaluate(OPENER_FOCUSED), "Der Fokus steht nicht auf dem Knopf in der Karte");
    });
  });
}

function connectingTests() {
  test(`Am Rechner: Nach „${CONNECT}“ steht da, dass der Kunde jetzt anrufen soll, und die Nummer von Hermes zum Abtippen`, async () => {
    await withCustomer({ size: DESKTOP }, async (tab) => {
      await press(tab, CONNECT);
      await showsExactly(tab, WAITING_AT_COMPUTER);
      const seen = await lookWhen(tab, "Die Nummer von Hermes steht im Fenster", windowSays(NUMBER_SHOWN));
      assert.deepEqual(callLinks(seen), [], "Ein Rechner kann nicht anrufen");
      assert.deepEqual(phoneRequests().map(({ action }) => action), ["connect"]);
    });
  });

  for (const [phone, userAgent] of [["iPhone", IPHONE], ["Android", ANDROID]]) {
    test(`${phone}: Nach „${CONNECT}“ ruft ein Knopf Hermes an`, async () => {
      await withCustomer({ size: PHONE, userAgent }, async (tab) => {
        await press(tab, CONNECT);
        await showsExactly(tab, WAITING_ON_PHONE);
        const seen = await lookWhen(tab, "Der Knopf zum Anrufen steht da", linkIsShown(CALL_TARGET));
        assert.deepEqual(callLinks(seen), [{ text: CALL_BUTTON, href: CALL_TARGET }]);
        assert.deepEqual(phoneRequests().map(({ action }) => action), ["connect"]);
      });
    });
  }

  test("Ruft der Kunde an, während die Seite offen ist, fragt sie ohne Neuladen, ob das seine Nummer ist", async () => {
    await withCustomer({}, async (tab, server) => {
      await press(tab, CONNECT);
      await showsExactly(tab, WAITING_AT_COMPUTER);
      server.changes({ handyFenster: callerSeen(CALLER) });
      await tab.until(`„${IS_IT_YOURS}“ steht da`, windowSays(IS_IT_YOURS));
      await showsExactly(tab, SEEN_VIEW);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  test("Kommt der Kunde vom Telefonat in den Tab zurück, fragt die Seite, ob das seine Nummer ist", async () => {
    await withCustomer({ size: PHONE, userAgent: IPHONE }, async (tab, server) => {
      await press(tab, CONNECT);
      await showsExactly(tab, WAITING_ON_PHONE);
      await comeBackFromCall(tab, server, CALLER);
      await showsExactly(tab, SEEN_VIEW);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  for (const [where, visitor, waiting, hidden] of [
    ["Am Rechner", { size: DESKTOP }, WAITING_AT_COMPUTER, HIDDEN_AT_COMPUTER],
    ["Am Handy", { size: PHONE, userAgent: IPHONE }, WAITING_ON_PHONE, HIDDEN_ON_PHONE],
  ]) {
    test(`${where}: War die Nummer unterdrückt, sagt die Seite das und zeigt weiter, wie der Kunde Hermes anruft. Ruft er sichtbar an, fragt sie nach der Nummer`, async () => {
      await withCustomer({ ...visitor, handyFenster: WAITING_FOR_CALL }, async (tab, server) => {
        await showsExactly(tab, waiting);
        await comeBackAfter(tab, server, { handyFenster: CALLER_HIDDEN });
        await showsExactly(tab, hidden);
        await comeBackFromCall(tab, server, CALLER);
        await showsExactly(tab, SEEN_VIEW);
      });
    });
  }

  for (const [name, stateAfter] of [["", null], [", auch wenn der Bereich danach nicht neu lädt", serverError]]) {
    test(`„${YES}“ bestätigt genau die angezeigte Nummer. Danach steht sie nur noch gekürzt da${name}`, async () => {
      await withCustomer({ handyFenster: callerSeen(CALLER) }, async (tab) => {
        await showsExactly(tab, SEEN_VIEW);
        if (stateAfter) answerStateWith(stateAfter);
        await press(tab, YES);
        await showsExactly(tab, connectedView(MASKED));
        assert.deepEqual(phoneRequests(), [{ action: "confirm", sent: { privateNumber: CALLER } }]);
        await assertPhoneRow(tab, { says: MASKED, button: CHANGE, not: [NO_PHONE_YET, CONNECT_IN_CARD] });
        await assertFullNumberNowhere(tab);
      });
    });
  }

  test(`„${NO}“ verwirft die gesehene Nummer, und nach dem nächsten Anruf fragt die Seite nach der neuen`, async () => {
    await withCustomer({ handyFenster: callerSeen(OTHER_CALLER) }, async (tab, server) => {
      await press(tab, NO);
      await showsExactly(tab, WAITING_AT_COMPUTER);
      assert.deepEqual(phoneRequests().map(({ action }) => action), ["connect"]);
      await comeBackFromCall(tab, server, CALLER);
      await showsExactly(tab, SEEN_VIEW);
    });
  });
}

function changingTests() {
  const saved = { privateNumber: MASKED_BEFORE };

  test(`„${CHANGE}“ wartet auf einen neuen Anruf. Bis zum OK zeigt die Karte die alte Nummer, danach die neue`, async () => {
    await withCustomer(saved, async (tab, server) => {
      await press(tab, CHANGE);
      await showsExactly(tab, WAITING_AT_COMPUTER);
      await assertPhoneRow(tab, { says: MASKED_BEFORE, button: CHANGE });
      await comeBackFromCall(tab, server, CALLER);
      await showsExactly(tab, SEEN_VIEW);
      await assertPhoneRow(tab, { says: MASKED_BEFORE, button: CHANGE });
      await press(tab, YES);
      await showsExactly(tab, connectedView(MASKED));
      await assertPhoneRow(tab, { says: MASKED, button: CHANGE, not: [MASKED_BEFORE] });
      assert.deepEqual(phoneRequests().map(({ action }) => action), ["connect", "confirm"]);
    });
  });

  for (const [name, stateAfter] of [["", null], [", auch wenn der Bereich danach nicht neu lädt", serverError]]) {
    test(`„${REMOVE}“ löscht die Nummer, und „${CONNECT}“ ist wieder da${name}`, async () => {
      await withCustomer(saved, async (tab) => {
        await tab.until(`„${REMOVE}“ steht da`, buttonShown(REMOVE));
        if (stateAfter) answerStateWith(stateAfter);
        await press(tab, REMOVE);
        await showsExactly(tab, [...NOT_CONNECTED_VIEW, REMOVED]);
        await assertPhoneRow(tab, { says: NO_PHONE_YET, button: CONNECT_IN_CARD, not: [CHANGE, MASKED_BEFORE] });
        assert.deepEqual(phoneRequests().map(({ action }) => action), ["remove"]);
      });
    });
  }

  test("Scheitert das Entfernen, bleibt die Nummer stehen, und die Seite bittet um einen neuen Versuch", async () => {
    await withCustomer({ ...saved, phone: () => ({ remove: storageDown }) }, async (tab) => {
      await press(tab, REMOVE);
      await showsExactly(tab, [...connectedView(MASKED_BEFORE), NOT_REMOVED]);
      await assertPhoneRow(tab, { says: MASKED_BEFORE, button: CHANGE });
    });
  });
}

function timeIsUpTests() {
  for (const [name, options, label] of [["ersten Verbinden", {}, CONNECT], ["Ändern", { privateNumber: MASKED_BEFORE }, CHANGE]]) {
    test(`Ruft der Kunde beim ${name} zehn Minuten lang nicht an, sagt die Seite, dass die Zeit um ist. „${AGAIN}“ wartet auf einen neuen Anruf`, async () => {
      await withCustomer(options, async (tab, server) => {
        await press(tab, label);
        await showsExactly(tab, WAITING_AT_COMPUTER);
        await comeBackAfterTimeIsUp(tab, server);
        await showsExactly(tab, EXPIRED_VIEW);
        await press(tab, AGAIN);
        await showsExactly(tab, WAITING_AT_COMPUTER);
        assert.deepEqual(phoneRequests().map(({ action }) => action), ["connect", "connect"]);
      });
    });
  }

  for (const [name, handyFenster, view] of [["eine Nummer gesehen", callerSeen(CALLER), SEEN_VIEW], ["eine unterdrückte Nummer gesehen", CALLER_HIDDEN, HIDDEN_AT_COMPUTER]]) {
    test(`Auch wenn Hermes schon ${name} hat, ist die Zeit nach zehn Minuten ohne OK um`, async () => {
      await withCustomer({ handyFenster }, async (tab, server) => {
        await showsExactly(tab, view);
        await comeBackAfterTimeIsUp(tab, server);
        await showsExactly(tab, EXPIRED_VIEW);
      });
    });
  }

  test(`Ist die Zeit beim „${YES}“ schon um, sagt die Seite das statt eines Fehlers`, async () => {
    const tooLate = (server) => ({
      confirm() {
        server.changes({ handyFenster: null });
        return notConfirmed();
      },
    });
    await withCustomer({ handyFenster: callerSeen(CALLER), phone: tooLate }, async (tab) => {
      await press(tab, YES);
      await showsExactly(tab, EXPIRED_VIEW);
    });
  });

  for (const [name, broken] of [["Kann der Server nicht speichern", storageDown], ["Reißt die Verbindung ab", noConnection]]) {
    test(`„${AGAIN}“: ${name}, sagt die Seite das, und der nächste Versuch gelingt`, async () => {
      await withCustomer({ handyFenster: WAITING_FOR_CALL, phone: () => ({ connect: broken }) }, async (tab, server) => {
        await showsExactly(tab, WAITING_AT_COMPUTER);
        await comeBackAfterTimeIsUp(tab, server);
        await press(tab, AGAIN);
        await showsExactly(tab, [...EXPIRED_VIEW, DID_NOT_WORK]);
        answerPhoneWith(server.phone);
        await press(tab, AGAIN);
        await showsExactly(tab, WAITING_AT_COMPUTER);
      });
    });
  }

  for (const [name, privateNumber, view] of [["ohne verbundenes Handy", null, NOT_CONNECTED_VIEW], ["mit verbundenem Handy", MASKED_BEFORE, connectedView(MASKED_BEFORE)]]) {
    test(`Wer das Fenster nach Ablauf der Zeit schließt und wieder öffnet, sieht ${name} den normalen Stand`, async () => {
      await withCustomer({ privateNumber, handyFenster: WAITING_FOR_CALL }, async (tab, server) => {
        await showsExactly(tab, WAITING_AT_COMPUTER);
        await comeBackAfterTimeIsUp(tab, server);
        await showsExactly(tab, EXPIRED_VIEW);
        await closeWindow(tab);
        await openPhoneWindow(tab);
        await showsExactly(tab, view);
      });
    });
  }

  for (const [name, before, after, view] of [
    ["zum ersten Mal verbunden", null, MASKED, connectedView(MASKED)],
    ["ein anderes Handy verbunden", MASKED_BEFORE, MASKED, connectedView(MASKED)],
    ["die Nummer entfernt", MASKED_BEFORE, null, NOT_CONNECTED_VIEW],
  ]) {
    test(`Hat der Kunde in einem anderen Tab ${name}, zeigt die Seite das und nicht „${TIME_IS_UP}“`, async () => {
      await withCustomer({ privateNumber: before, handyFenster: WAITING_FOR_CALL }, async (tab, server) => {
        await showsExactly(tab, WAITING_AT_COMPUTER);
        await comeBackAfter(tab, server, { privateNumber: after, handyFenster: null });
        await showsExactly(tab, view);
      });
    });
  }

  test(`Hat der Kunde in einem anderen Tab verbunden und klickt hier „${REMOVE}“, ist die Nummer entfernt, und es steht nicht „${TIME_IS_UP}“ da`, async () => {
    await withCustomer({ handyFenster: WAITING_FOR_CALL }, async (tab, server) => {
      await showsExactly(tab, WAITING_AT_COMPUTER);
      await comeBackAfter(tab, server, { privateNumber: MASKED, handyFenster: null });
      await showsExactly(tab, connectedView(MASKED));
      await press(tab, REMOVE);
      await showsExactly(tab, [...NOT_CONNECTED_VIEW, REMOVED]);
    });
  });

  test(`Hat der Kunde hier schon einmal verbunden und beginnt in einem anderen Tab mit „${CHANGE}“, sagt die Seite auch hier, wenn die Zeit um ist`, async () => {
    await withCustomer({ handyFenster: callerSeen(CALLER) }, async (tab, server) => {
      await press(tab, YES);
      await showsExactly(tab, connectedView(MASKED));
      await comeBackAfter(tab, server, { handyFenster: WAITING_FOR_CALL });
      await showsExactly(tab, WAITING_AT_COMPUTER);
      await comeBackAfterTimeIsUp(tab, server);
      await showsExactly(tab, EXPIRED_VIEW);
    });
  });
}

function sameNumberAgainTests() {
  const sameNumberSeen = { privateNumber: MASKED, handyFenster: callerSeen(CALLER) };

  test(`Bestätigt der Kunde dieselbe Nummer noch einmal, ist sie verbunden, und es steht nicht „${TIME_IS_UP}“ da`, async () => {
    await withCustomer(sameNumberSeen, async (tab) => {
      await press(tab, YES);
      await showsExactly(tab, connectedView(MASKED));
    });
  });

  test(`Geht die Antwort auf das OK zur selben Nummer verloren, steht kurz darauf die verbundene Nummer da und nicht „${TIME_IS_UP}“`, async () => {
    const answerLost = ({ phone }) => ({
      confirm(sent) {
        phone.confirm(sent);
        return noConnection();
      },
    });
    await withCustomer({ ...sameNumberSeen, phone: answerLost }, async (tab) => {
      await press(tab, YES);
      await showsExactly(tab, connectedView(MASKED));
    });
  });

  test(`Lädt der Bereich neu, bevor die Antwort auf das OK zur selben Nummer da ist, steht die verbundene Nummer da und nicht „${TIME_IS_UP}“`, async () => {
    let answer;
    const answered = new Promise((resolve) => { answer = resolve; });
    const slowAnswer = ({ phone }) => ({
      confirm(sent) {
        const reply = phone.confirm(sent);
        return answered.then(() => reply);
      },
    });
    await withCustomer({ ...sameNumberSeen, phone: slowAnswer }, async (tab) => {
      await press(tab, YES);
      await untilRequested(1);
      await tab.evaluate(LEAVE_TAB);
      await tab.evaluate(RETURN_TO_TAB);
      try {
        await showsExactly(tab, connectedView(MASKED));
      } finally {
        answer();
      }
    });
  });

  test(`Kam das OK nicht an und beginnt der Kunde mit „${NO}“ von vorn, sagt die Seite auch beim neuen Anruf, wenn die Zeit um ist`, async () => {
    await withCustomer({ ...sameNumberSeen, phone: () => ({ confirm: storageDown }) }, async (tab, server) => {
      await press(tab, YES);
      await showsExactly(tab, [...SEEN_VIEW, DID_NOT_WORK]);
      await press(tab, NO);
      await showsExactly(tab, WAITING_AT_COMPUTER);
      await comeBackAfterTimeIsUp(tab, server);
      await showsExactly(tab, EXPIRED_VIEW);
    });
  });
}

const START_CONNECTING = { action: "connect", label: CONNECT, options: {}, before: NOT_CONNECTED_VIEW, after: WAITING_AT_COMPUTER };
const CONFIRM_NUMBER = { action: "confirm", label: YES, options: { handyFenster: callerSeen(CALLER) }, before: SEEN_VIEW, after: connectedView(MASKED) };
const REMOVE_NUMBER = { action: "remove", label: REMOVE, options: { privateNumber: MASKED_BEFORE }, before: connectedView(MASKED_BEFORE), after: [...NOT_CONNECTED_VIEW, REMOVED] };

function failureTests() {
  for (const { action, label, options, before: viewBefore, after: viewAfter } of [START_CONNECTING, CONFIRM_NUMBER]) {
    for (const [name, broken] of [["Kann der Server nicht speichern", storageDown], ["Reißt die Verbindung ab", noConnection]]) {
      test(`„${label}“: ${name}, sagt die Seite das. Die Ansicht bleibt, und der nächste Versuch gelingt`, async () => {
        await withCustomer({ ...options, phone: () => ({ [action]: broken }) }, async (tab, server) => {
          await press(tab, label);
          await showsExactly(tab, [...viewBefore, DID_NOT_WORK]);
          answerPhoneWith(server.phone);
          await press(tab, label);
          await showsExactly(tab, viewAfter);
        });
      });
    }
  }

  for (const { action, label, options, after: viewAfter } of [START_CONNECTING, CONFIRM_NUMBER, REMOVE_NUMBER]) {
    test(`Solange der Server auf „${label}“ nicht geantwortet hat, löst kein weiterer Klick etwas aus`, async () => {
      let answer;
      const answered = new Promise((resolve) => { answer = resolve; });
      const slowly = ({ phone }) => ({ [action]: (sent) => answered.then(() => phone[action](sent)) });
      await withCustomer({ ...options, phone: slowly }, async (tab) => {
        await press(tab, label);
        await untilRequested(1);
        await tab.evaluate(CLICK_EVERY_BUTTON);
        await pause(SHORT_WAIT_MS);
        answer();
        await showsExactly(tab, viewAfter);
        assert.deepEqual(phoneRequests().map((request) => request.action), [action]);
      });
    });

    test(`Ist die Anmeldung bei „${label}“ abgelaufen, führt die Seite zur Anmeldung und zeigt nichts mehr vom Kunden`, async () => {
      await withCustomer({ ...options, phone: () => ({ [action]: signedOut }) }, async (tab) => {
        await tab.until(`„${label}“ steht da`, buttonShown(label));
        answerStateWith(signedOut);
        await press(tab, label);
        await lookWhen(tab, `„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
        assert.ok(await tab.evaluate(linkIsShown(LOGIN_TARGET)), "Der Weg zur Anmeldung fehlt");
        assert.ok(await tab.evaluate(NO_SHEET), "Das Fenster liegt noch über der Anmeldung");
        await assertFullNumberNowhere(tab);
      });
    });
  }

  for (const [{ action, label, options, before: viewBefore }, said] of [[START_CONNECTING, DID_NOT_WORK], [REMOVE_NUMBER, NOT_REMOVED]]) {
    test(`Ist die Anmeldung bei „${label}“ abgelaufen und der Server gleich danach gestört, sagt die Seite, dass es nicht geklappt hat`, async () => {
      await withCustomer({ ...options, phone: () => ({ [action]: signedOut }) }, async (tab) => {
        await tab.until(`„${label}“ steht da`, buttonShown(label));
        answerStateWith(serverError);
        await press(tab, label);
        await showsExactly(tab, [...viewBefore, said]);
        answerStateWith(signedOut);
        await comeBackAfterAMinute(tab);
        await tab.until(`„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
      });
    });
  }
}

function newStateTests() {
  test(`Gilt die angezeigte Nummer beim „${YES}“ nicht mehr, zeigt die Seite den neuen Stand statt eines Fehlers`, async () => {
    const newWindowElsewhere = (server) => ({
      confirm() {
        server.changes({ handyFenster: WAITING_FOR_CALL });
        return notConfirmed();
      },
    });
    await withCustomer({ handyFenster: callerSeen(CALLER), phone: newWindowElsewhere }, async (tab) => {
      await press(tab, YES);
      await showsExactly(tab, WAITING_AT_COMPUTER);
    });
  });

  test(`Hat Hermes beim Klick auf „${CONNECT}“ keine Nummer mehr, zeigt die Seite den neuen Stand statt eines Fehlers`, async () => {
    const numberGone = (server) => ({
      connect() {
        server.changes({ numberStatus: "none" });
        return noActiveNumber();
      },
    });
    await withCustomer({ phone: numberGone }, async (tab) => {
      await press(tab, CONNECT);
      await showsExactly(tab, [TITLE, INTRO]);
    });
  });

  test("Geht nur die Antwort auf das OK verloren, steht kurz darauf die verbundene Nummer ohne Fehlerhinweis da", async () => {
    const answerLost = ({ phone }) => ({
      confirm(sent) {
        phone.confirm(sent);
        return noConnection();
      },
    });
    await withCustomer({ handyFenster: callerSeen(CALLER), phone: answerLost }, async (tab) => {
      await press(tab, YES);
      await tab.until("Die gekürzte Nummer steht im Fenster", windowSays(MASKED));
      await showsExactly(tab, connectedView(MASKED));
    });
  });

  test("Nach dem Schließen und Öffnen des Fensters steht der alte Fehlerhinweis nicht mehr da", async () => {
    await withCustomer({ phone: () => ({ connect: storageDown }) }, async (tab) => {
      await press(tab, CONNECT);
      await showsExactly(tab, [...NOT_CONNECTED_VIEW, DID_NOT_WORK]);
      await closeWindow(tab);
      await openPhoneWindow(tab);
      await showsExactly(tab, NOT_CONNECTED_VIEW);
    });
  });

  test("Läuft die Anmeldung im Hintergrund ab, sind eigene Nummer und Code der Rufumleitung weg", async () => {
    await withCustomer({ privateNumber: MASKED_BEFORE }, async (tab) => {
      await tab.until("Die eigene Nummer steht da", windowSays(MASKED_BEFORE));
      await tab.until("Der Code steht da", windowSays(CODE));
      answerStateWith(signedOut);
      await comeBackAfterAMinute(tab);
      const seen = await lookWhen(tab, `„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
      assert.ok(await tab.evaluate(NO_SHEET), "Das Fenster liegt noch über der Anmeldung");
      const left = await tab.evaluate(EVERYTHING_IN_DOCUMENT);
      for (const gone of [MASKED_BEFORE, CODE]) assert.ok(!left.includes(gone), `„${gone}“ steht noch im Dokument`);
      assert.deepEqual(dialLinks(seen), []);
      assert.ok(!allTexts(seen).includes(FORWARDING), "Die Rufumleitung ist ohne Anmeldung noch zu sehen");
    });
  });
}

function keyboardTests() {
  for (const { label, options, next } of [{ ...CONFIRM_NUMBER, next: CHANGE }, { ...REMOVE_NUMBER, next: CONNECT }]) {
    test(`Wer „${label}“ mit der Tastatur drückt, steht danach auf „${next}“`, async () => {
      await withCustomer(options, async (tab) => {
        await pressWithKeyboard(tab, label);
        await tab.until(`Der Fokus steht auf „${next}“`, buttonFocused(next));
      });
    });
  }

  test(`Ist die Zeit um, während der Fokus auf „${YES}“ steht, steht er danach auf „${AGAIN}“`, async () => {
    await withCustomer({ handyFenster: callerSeen(CALLER) }, async (tab, server) => {
      await tab.until(`„${YES}“ steht da`, buttonShown(YES));
      await tab.evaluate(`${dialogButton(YES)}.focus()`);
      await comeBackAfterTimeIsUp(tab, server);
      await tab.until(`Der Fokus steht auf „${AGAIN}“`, buttonFocused(AGAIN));
    });
  });

  test("Ein Vorleseprogramm sagt von selbst an, dass Hermes die Nummer gesehen hat", async () => {
    await withCustomer({ handyFenster: WAITING_FOR_CALL }, async (tab, server) => {
      await showsExactly(tab, WAITING_AT_COMPUTER);
      await comeBackFromCall(tab, server, CALLER);
      await showsExactly(tab, SEEN_VIEW);
      const announced = await tab.evaluate(ANNOUNCED);
      assert.ok(announced.includes(IS_IT_YOURS), `„${IS_IT_YOURS}“ wird nicht angesagt (angesagt: „${announced}“)`);
    });
  });
}

function forwardingTests() {
  for (const numberStatus of ["provisioning", "failed", "none"]) {
    test(`Ohne aktive Hermes-Nummer (${numberStatus}) gibt es nichts anzurufen: „${CONNECT}“ und die Rufumleitung fehlen`, async () => {
      await withCustomer({ numberStatus }, async (tab) => {
        await showsExactly(tab, [TITLE, INTRO]);
        const seen = await lookWhen(tab, "Der Satz zum Handy steht da", windowSays(INTRO));
        for (const text of [FORWARDING, CODE_START, SWITCH_OFF_CODE]) assert.ok(!allTexts(seen).includes(text), `„${text}“ steht ohne Nummer da`);
      });
    });
  }

  test(`Ohne aktive Hermes-Nummer lässt sich ein verbundenes Handy entfernen, aber nicht ändern`, async () => {
    await withCustomer({ numberStatus: "none", privateNumber: MASKED_BEFORE }, async (tab) => {
      await showsExactly(tab, [TITLE, recognizesAt(MASKED_BEFORE), REMOVE]);
    });
  });

  test(`Trifft die Hermes-Nummer ein, erscheinen „${CONNECT}“ und die Rufumleitung ohne Neuladen`, async () => {
    await withCustomer({ numberStatus: "provisioning" }, async (tab, server) => {
      await showsExactly(tab, [TITLE, INTRO]);
      server.changes({ numberStatus: "active" });
      await lookWhen(tab, "Der Code der Rufumleitung steht da", windowSays(CODE));
      await showsExactly(tab, NOT_CONNECTED_VIEW);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  test("Bei der Rufumleitung stehen der Code, der Weg zum Ausschalten und der Hinweis auf Gebühren für das Ausland", async () => {
    await withCustomer({}, async (tab) => {
      const seen = await lookWhen(tab, "Der Code steht da", windowSays(CODE));
      for (const text of [FORWARDING, SWITCH_OFF_CODE]) assert.ok(allTexts(seen).includes(text), `„${text}“ fehlt (gesehen: ${seen.texts.join(" | ")})`);
      assert.ok(sentences(seen).some((one) => /Ausland/i.test(one) && /Gebühr/i.test(one)), "Der Hinweis fehlt, dass der eigene Anbieter Gebühren für das Ausland berechnen kann");
    });
  });

  for (const [lang, abroad, fee] of [["de", /Ausland/i, /Gebühr/i], ["en", /abroad/i, /charge|fee/i]]) {
    test(`Wer eine kanadische Nummer hat, liest nirgends, es sei eine US-Nummer. Der Hinweis auf Gebühren für das Ausland bleibt (${lang})`, async () => {
      await withCustomer({ lang, numberCountry: "CA" }, async (tab) => {
        const seen = await lookWhen(tab, "Der Code steht da", windowSays(CODE));
        assert.deepEqual(seen.texts.filter((text) => /\bUSA?\b/.test(text)), [], "Die Seite nennt bei einer kanadischen Nummer die USA");
        assert.ok(sentences(seen).some((one) => abroad.test(one) && fee.test(one)), "Der Hinweis fehlt, dass der eigene Anbieter Gebühren für das Ausland berechnen kann");
      });
    });
  }

  for (const [name, options] of [["eine Zahlung offen ist", { zustand: "zahlung_offen" }], ["die Gesprächszeit aufgebraucht ist", { remainingMinutes: 0 }]]) {
    test(`Geht niemand ran, weil ${name}, verspricht auch die Rufumleitung nichts anderes. Ausschalten lässt sie sich weiter`, async () => {
      await withCustomer(options, async (tab) => {
        await lookWhen(tab, "Der Code steht da", windowSays(CODE));
        const texts = (await tab.evaluate(FORWARDING_TEXTS)).join(" ");
        assert.doesNotMatch(texts, HERMES_ANSWERS);
        assert.match(texts, /niemand ran/, "Bei der Rufumleitung steht nicht, dass gerade niemand rangeht");
        assert.ok(texts.includes(SWITCH_OFF_CODE), `${SWITCH_OFF_CODE} zum Ausschalten fehlt`);
        answerStateWith(customer().state);
        await comeBackAfterAMinute(tab);
        await tab.until("Sobald wieder jemand rangeht, sagt es auch die Rufumleitung", `${HERMES_ANSWERS}.test(${FORWARDING_TEXTS}.join(" "))`);
      });
    });
  }

  test("Kopieren legt den ganzen Code in die Zwischenablage und sagt „Kopiert“", async () => {
    await withCustomer({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await tab.until("Der Code steht da", windowSays(CODE));
      await tab.evaluate(CLICK_COPY_CODE);
      await tab.until(`„${COPIED}“ steht da`, windowSays(COPIED));
      assert.deepEqual(await tab.evaluate("window.__kopiert"), [CODE]);
    });
  });

  test("Verweigert der Browser das Kopieren, ist der Code markiert, und die Seite sagt das statt „Kopiert“", async () => {
    await withCustomer({ beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await tab.until("Der Code steht da", windowSays(CODE));
      await tab.evaluate(CLICK_COPY_CODE);
      const seen = await lookWhen(tab, "Die Seite sagt, dass der Code markiert ist", windowMatches(/Code[^.]*markiert/i));
      assert.ok(!allTexts(seen).includes(COPIED), "Die Seite sagt „Kopiert“, obwohl nichts kopiert wurde");
      assert.equal(await tab.evaluate("String(getSelection()).trim()"), CODE, "Der Code ist nicht markiert");
    });
  });

  test("Android: „Auf diesem Handy einrichten“ öffnet die Telefon-App mit dem vollständigen Code", async () => {
    await withCustomer({ size: PHONE, userAgent: ANDROID }, async (tab) => {
      const seen = await lookWhen(tab, `„${SET_UP_HERE}“ steht da`, windowSays(SET_UP_HERE));
      assert.deepEqual(dialLinks(seen).map(({ text, href }) => ({ text, href })), [{ text: SET_UP_HERE, href: DIAL_TARGET }]);
    });
  });

  test("iPhone: Statt des Knopfs, den Apple nicht wählen lässt, steht da, dass man den Code in der Telefon-App einfügt und anruft", async () => {
    await withCustomer({ size: PHONE, userAgent: IPHONE }, async (tab) => {
      const seen = await lookWhen(tab, "Der Code steht da", windowSays(CODE));
      assert.deepEqual(dialLinks(seen), []);
      assert.ok(!allTexts(seen).includes(SET_UP_HERE), `„${SET_UP_HERE}“ steht da, geht auf dem iPhone aber nicht`);
      const explained = sentences(seen).some((one) => /Telefon-App/.test(one) && /füg/i.test(one) && /\bruf|anruf|wähl/i.test(one));
      assert.ok(explained, `Kein Satz sagt, dass man den Code in der Telefon-App einfügt und anruft (gesehen: ${seen.texts.join(" | ")})`);
    });
  });

  test("Am Computer bietet die Seite nicht an, etwas „auf diesem Handy“ einzurichten", async () => {
    await withCustomer({ size: DESKTOP }, async (tab) => {
      const seen = await lookWhen(tab, "Der Code steht da", windowSays(CODE));
      assert.deepEqual(dialLinks(seen), []);
      assert.ok(!allTexts(seen).includes(SET_UP_HERE));
    });
  });
}

const EN_TITLE = "Your own number";
const EN_INTRO = "So Hermes recognizes you when you talk on the phone.";
const EN_CALL_NOW = "Call Hermes now. You’ll briefly hear a busy signal, that’s how it should be. You have 10 minutes.";
const EN_HIDDEN = "Your number was hidden. Turn on caller ID and call again.";
const EN_CONNECTED = `Hermes recognizes you at ${MASKED_BEFORE} when it calls you and when you call it.`;
const EN_NOT_CONNECTED = [EN_TITLE, EN_INTRO, "Connect my phone"];

const VIEWS = [
  { name: "Noch nicht verbunden", german: NOT_CONNECTED_VIEW, english: EN_NOT_CONNECTED },
  { name: "Warten auf den Anruf am Rechner", size: DESKTOP, handyFenster: WAITING_FOR_CALL, german: WAITING_AT_COMPUTER, english: [EN_TITLE, EN_CALL_NOW, NUMBER_SHOWN] },
  { name: "Warten auf den Anruf am Handy", userAgent: IPHONE, handyFenster: WAITING_FOR_CALL, german: WAITING_ON_PHONE, english: [EN_TITLE, EN_CALL_NOW, `Call ${NUMBER_SHOWN}`] },
  { name: "Nummer unterdrückt am Rechner", size: DESKTOP, handyFenster: CALLER_HIDDEN, german: HIDDEN_AT_COMPUTER, english: [EN_TITLE, EN_HIDDEN, NUMBER_SHOWN] },
  { name: "Nummer unterdrückt am Handy", userAgent: IPHONE, handyFenster: CALLER_HIDDEN, german: HIDDEN_ON_PHONE, english: [EN_TITLE, EN_HIDDEN, `Call ${NUMBER_SHOWN}`] },
  { name: "Zeit ist um", handyFenster: WAITING_FOR_CALL, then: comeBackAfterTimeIsUp, german: EXPIRED_VIEW, english: [EN_TITLE, "Time’s up.", "Try again"] },
  { name: "Nummer gesehen", handyFenster: callerSeen(CALLER), german: SEEN_VIEW, english: [EN_TITLE, "Is this your number?", CALLER, "Yes, that’s me", "No, try again"] },
  { name: "Verbunden", privateNumber: MASKED_BEFORE, german: connectedView(MASKED_BEFORE), english: [EN_TITLE, EN_CONNECTED, "Change", "Remove"] },
  { name: "Nicht geklappt", phone: () => ({ connect: storageDown }), pressed: CONNECT, german: [...NOT_CONNECTED_VIEW, DID_NOT_WORK], english: [...EN_NOT_CONNECTED, "That didn’t work. Please try again."] },
  { name: "Gerade entfernt", privateNumber: MASKED_BEFORE, pressed: REMOVE, german: [...NOT_CONNECTED_VIEW, REMOVED], english: [...EN_NOT_CONNECTED, "Removed. Hermes introduces itself to you like to anyone else again."] },
  { name: "Rufumleitung, während niemand rangeht", zustand: "zahlung_offen", german: NOT_CONNECTED_VIEW, english: EN_NOT_CONNECTED },
  { name: "Rufumleitung auf Android", userAgent: ANDROID, ready: SET_UP_HERE, german: NOT_CONNECTED_VIEW, english: EN_NOT_CONNECTED },
  { name: "Rufumleitung auf dem iPhone", userAgent: IPHONE, german: NOT_CONNECTED_VIEW, english: EN_NOT_CONNECTED },
];

function viewTests() {
  for (const { name, pressed, then = async () => {}, ready = CODE, german, english, ...options } of VIEWS) {
    test(`${name}: EN schaltet jeden Text um`, async () => {
      await withCustomer({ size: PHONE, ...options }, async (tab, server) => {
        await tab.until(`„${ready}“ steht da`, windowSays(ready));
        if (pressed) await press(tab, pressed);
        await then(tab, server);
        await showsExactly(tab, german);
        const before = await lookWhen(tab, `„${ready}“ steht da`, windowSays(ready));
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
        assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
        const after = await lookWhen(tab, "Die englische Fassung steht", textIsShown("Help"));
        await showsExactly(tab, english);
        assertTranslated(after, before);
      });
    });
  }
}

describe("Neuer Kundenbereich /app: eigenes Handy verbinden und Rufumleitung", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-eigene-nummer-"));
  after(stopAccountSite);

  cardTests();
  connectingTests();
  changingTests();
  timeIsUpTests();
  sameNumberAgainTests();
  failureTests();
  newStateTests();
  keyboardTests();
  forwardingTests();
  viewTests();
});
