import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED } from "./neue-seite-im-browser.js";
import { NO_SHEET, WAYS_TO_CLOSE_WINDOW, tapClose } from "./neuer-kundenbereich-blatt.js";
import {
  DESKTOP, IN_PAGE, LOGIN_TARGET, LONG_EMAIL, NUMBER_SHOWN, PHONE, SKIP, TAB_AND_CLOCK, account,
  answerPrivateNumberWith, answerStateWith, assertTranslated, clickLanguage, comeBackAfterAMinute, json, linkIsShown, lookWhen, noConnection, openPage,
  sentPrivateNumbers, serverError, signedOut, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const SAVE = "Speichern";
const CHANGE = "Ändern";
const REMOVE = "Entfernen";
const CANCEL = "Abbrechen";
const SAVED = "Gespeichert";
const REMOVED = "Entfernt";
const NOT_SAVED = /nicht gespeichert/i;
const ONCE_MORE = /noch einmal/i;
const EMPTY = "Bitte trag deine Nummer ein.";
const EXPIRED = "Deine Anmeldung ist abgelaufen";

const TYPED = "+49 171 3920012";
const TYPED_DIGITS = "1713920012";
const MASKED = "+49…0012";
const MASKED_BEFORE = "+43…4321";
const HALF_TYPED = "+49 17";

const PHONE_TITLE = "Dein Handy";
const NO_PHONE_YET = "Noch keins";
const ENTER_PHONE = "Eintragen";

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
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAVAILABLE = 503;
const SHORT_WAIT_MS = 400;
const LONGEST_WAIT_MS = 5000;
const CHECK_EVERY_MS = 25;

const invalidNumber = () => json(HTTP_BAD_REQUEST, { error: "invalid_private_number" });
const storageDown = () => json(HTTP_UNAVAILABLE, { error: "private_number_not_saved" });

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inPage = (expression) => `(() => { ${IN_PAGE};
  const field = [...document.querySelectorAll('input[type="tel"]')].find(isShown);
  return ${expression}; })()`;
const FIELD = inPage("field");
const FIELD_SHOWN = inPage("Boolean(field)");
const FIELD_VALUE = inPage("field?.value ?? null");
const FIELD_FOCUSED = inPage("Boolean(field) && field === document.activeElement");
const EVERYTHING_IN_DOCUMENT = `[document.body.textContent, ...[...document.querySelectorAll("input, textarea")].map((one) => one.value)].join(" | ")`;
const WINDOW = `document.querySelector("dialog[open]")`;
const windowMatches = (pattern) => inPage(`${pattern}.test((openSheet()?.texts ?? []).join(" "))`);
const windowSays = (text) => inPage(`(openSheet()?.texts ?? []).join(" ").includes(${JSON.stringify(text)})`);
const buttonShown = (label) => inPage(`Boolean(${WINDOW} && shownButton(${JSON.stringify(label)}, { scope: ${WINDOW} }))`);
const clickButton = (label) => inPage(`shownButton(${JSON.stringify(label)}, { scope: ${WINDOW} }).click()`);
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
const CLICK_ALL_FORM_BUTTONS = `document.querySelectorAll("form button").forEach((button) => { if (button.checkVisibility()) button.click(); })`;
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

function customer({ privateNumber = null, ...options } = {}) {
  let masked = privateNumber;
  return {
    state: ({ language } = {}) => account({ language, ...options, privateNumber: masked }),
    save: (sent) => {
      masked = sent.privateNumber ? MASKED : null;
      return json(HTTP_OK, { ok: true, hasPrivateNumber: Boolean(masked) });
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

async function withCustomer({ save, size, lang, userAgent, beforeScripts = [], openWindow = true, ...options }, check) {
  const server = customer(options);
  await withTab({ size, lang, userAgent, reply: server.state, beforeScripts: [TAB_AND_CLOCK, ...beforeScripts] }, async (tab) => {
    answerPrivateNumberWith(save ?? server.save);
    await openPage(tab);
    if (openWindow) await openPhoneWindow(tab);
    await check(tab, server);
  });
}

async function typeNumber(tab, text) {
  await tab.until("Das Feld für die eigene Nummer steht da", FIELD_SHOWN);
  await tab.evaluate(inPage("field.focus()"));
  await tab.type(text);
}

async function submitNumber(tab, text) {
  await typeNumber(tab, text);
  await tab.press("Enter");
}

async function startChanging(tab) {
  await tab.until(`„${CHANGE}“ steht da`, buttonShown(CHANGE));
  await tab.evaluate(clickButton(CHANGE));
  await tab.until("Das Feld für die neue Nummer steht da", FIELD_SHOWN);
}

async function untilSent(count) {
  const end = Date.now() + LONGEST_WAIT_MS;
  while (sentPrivateNumbers().length < count) {
    assert.ok(Date.now() < end, "Die Nummer wurde nicht abgeschickt");
    await pause(CHECK_EVERY_MS);
  }
}

async function assertFullNumberNowhere(tab) {
  const digits = (await tab.evaluate(EVERYTHING_IN_DOCUMENT)).replace(/\D/g, "");
  assert.ok(!digits.includes(TYPED_DIGITS), "Die volle eigene Nummer steht noch auf der Seite");
}

function assertSaved(seen) {
  assert.ok(allTexts(seen).includes(SAVED), `„${SAVED}“ fehlt (gesehen: ${seen.texts.join(" | ")})`);
  assert.doesNotMatch(allTexts(seen), NOT_SAVED);
}

function cardTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Ohne eigene Nummer sagt die Karte „${NO_PHONE_YET}“. „${ENTER_PHONE}“ öffnet das Fenster mit dem Feld und der Rufumleitung`, async () => {
      await withCustomer({ size, openWindow: false }, async (tab) => {
        const before = await lookWhen(tab, "Die Zeile zum Handy steht in der Karte", OPENER_SHOWN);
        await assertPhoneRow(tab, { says: NO_PHONE_YET, button: ENTER_PHONE, not: [CHANGE] });
        assert.equal(await tab.evaluate(FIELD_SHOWN), false, "Das Feld steht schon außerhalb des Fensters auf der Seite");
        assert.ok(!allTexts(before).includes(CODE_START), "Der Code steht schon außerhalb des Fensters auf der Seite");
        await openPhoneWindow(tab);
        await lookWhen(tab, "Das Fenster nennt den Code", windowSays(CODE));
        assert.ok(await tab.evaluate(FIELD_SHOWN), "Im Fenster fehlt das Feld für die Nummer");
      });
    });
  }

  test(`Mit eigener Nummer zeigt die Karte sie gekürzt, und „${CHANGE}“ öffnet das Fenster`, async () => {
    await withCustomer({ privateNumber: MASKED_BEFORE, openWindow: false }, async (tab) => {
      await tab.until("Die Zeile zum Handy steht in der Karte", OPENER_SHOWN);
      await assertPhoneRow(tab, { says: MASKED_BEFORE, button: CHANGE, not: [NO_PHONE_YET, ENTER_PHONE] });
      await openPhoneWindow(tab);
      await tab.until("Das Fenster zeigt die gespeicherte Nummer", windowSays(MASKED_BEFORE));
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
        await tab.until("Das Feld steht wieder da", FIELD_SHOWN);
      });
    });
  }

  test("Nach dem Speichern und Schließen steht die gekürzte Nummer in der Karte, und der Fokus auf „Ändern“", async () => {
    await withCustomer({}, async (tab) => {
      await submitNumber(tab, TYPED);
      await tab.until(`Die gekürzte Nummer ${MASKED} steht da`, windowSays(MASKED));
      await closeWindow(tab);
      await assertPhoneRow(tab, { says: MASKED, button: CHANGE, not: [NO_PHONE_YET, ENTER_PHONE] });
      assert.ok(await tab.evaluate(OPENER_FOCUSED), "Der Fokus steht nicht auf dem Knopf in der Karte");
    });
  });
}

function savingTests() {
  for (const [way, submit] of [["Klick auf „Speichern“", (tab) => tab.evaluate(clickButton(SAVE))], ["die Eingabetaste", (tab) => tab.press("Enter")]]) {
    test(`Speichern durch ${way} schickt genau die Eingabe. Danach steht nur noch die gekürzte Nummer da`, async () => {
      await withCustomer({}, async (tab) => {
        await typeNumber(tab, TYPED);
        assert.ok(await tab.evaluate(buttonShown(SAVE)), `Der Knopf „${SAVE}“ fehlt`);
        await submit(tab);
        const seen = await lookWhen(tab, `Die gekürzte Nummer ${MASKED} steht da`, windowSays(MASKED));
        assertSaved(seen);
        assert.deepEqual(sentPrivateNumbers(), [{ privateNumber: TYPED }]);
        assert.equal(await tab.evaluate(FIELD_SHOWN), false, "Das Feld steht noch neben der gespeicherten Nummer");
        await assertPhoneRow(tab, { says: MASKED, button: CHANGE, not: [NO_PHONE_YET, ENTER_PHONE] });
        await assertFullNumberNowhere(tab);
      });
    });
  }

  test("Wird die Nummer gespeichert und lädt nur der Bereich danach nicht neu, steht „Gespeichert“ da. Die gekürzte Nummer folgt beim nächsten Laden", async () => {
    await withCustomer({}, async (tab, server) => {
      await tab.until("Das Feld steht da", FIELD_SHOWN);
      answerStateWith(serverError);
      await submitNumber(tab, TYPED);
      await lookWhen(tab, `„${SAVED}“ steht da`, windowSays(SAVED));
      await pause(SHORT_WAIT_MS);
      assertSaved(await lookWhen(tab, `„${SAVED}“ steht noch da`, windowSays(SAVED)));
      await assertPhoneRow(tab, { button: CHANGE, not: [NO_PHONE_YET, ENTER_PHONE] });
      await assertFullNumberNowhere(tab);
      answerStateWith(server.state);
      await comeBackAfterAMinute(tab);
      await tab.until(`Die gekürzte Nummer ${MASKED} steht da`, windowSays(MASKED));
    });
  });

  for (const [name, text] of [["Ein leeres Feld", ""], ["Ein Feld nur mit Leerzeichen", "   "]]) {
    test(`${name} wird nicht abgeschickt, und die Seite bittet um die Nummer`, async () => {
      await withCustomer({}, async (tab) => {
        await submitNumber(tab, text);
        await lookWhen(tab, `„${EMPTY}“ steht da`, windowSays(EMPTY));
        assert.deepEqual(sentPrivateNumbers(), []);
      });
    });
  }

  test("Während die Nummer gespeichert wird, lässt sie sich nicht noch einmal abschicken", async () => {
    let answer;
    const answered = new Promise((resolve) => { answer = resolve; });
    const server = customer();
    await withCustomer({ save: (sent) => answered.then(() => server.save(sent)) }, async (tab) => {
      answerStateWith(server.state);
      await submitNumber(tab, TYPED);
      await untilSent(1);
      await tab.press("Enter");
      await tab.evaluate(CLICK_ALL_FORM_BUTTONS);
      await pause(SHORT_WAIT_MS);
      const during = await tab.evaluate(windowSays(SAVED));
      answer();
      await tab.until(`„${SAVED}“ steht da`, windowSays(SAVED));
      assert.equal(during, false, "Die Seite sagt „Gespeichert“, bevor der Server geantwortet hat");
      assert.equal(sentPrivateNumbers().length, 1, "Die Nummer wurde mehrfach abgeschickt");
    });
  });

  test("Das Feld hat für Vorleseprogramme auf Deutsch und Englisch einen eigenen Namen", async () => {
    await withCustomer({}, async (tab) => {
      await tab.until("Das Feld steht da", FIELD_SHOWN);
      const spokenName = async () => (await tab.readAloud(FIELD)).find(({ role }) => role === "textbox")?.name;
      const german = await spokenName();
      assert.match(german, /nummer/i);
      await tab.evaluate(clickLanguage("EN"));
      await tab.until("Die englische Fassung steht", `document.documentElement.lang === "en"`);
      assert.match(await spokenName(), /number/i);
    });
  });
}

function changingTests() {
  const saved = { privateNumber: MASKED_BEFORE };

  test("Mit gespeicherter Nummer stehen die gekürzte Nummer, „Ändern“ und „Entfernen“ da, aber kein Feld", async () => {
    await withCustomer(saved, async (tab) => {
      await lookWhen(tab, `Die gekürzte Nummer ${MASKED_BEFORE} steht da`, windowSays(MASKED_BEFORE));
      for (const label of [CHANGE, REMOVE]) assert.ok(await tab.evaluate(buttonShown(label)), `Der Knopf „${label}“ fehlt`);
      assert.equal(await tab.evaluate(FIELD_SHOWN), false, "Das Feld steht neben der gespeicherten Nummer");
    });
  });

  for (const [name, masked] of [["Eine neue Nummer ersetzt die alte", MASKED_BEFORE], ["Auch wer dieselbe Nummer noch einmal einträgt, liest „Gespeichert“", MASKED]]) {
    test(name, async () => {
      await withCustomer({ privateNumber: masked }, async (tab) => {
        await startChanging(tab);
        assert.equal(await tab.evaluate(FIELD_VALUE), "", "Im Feld steht schon etwas");
        assert.ok(await tab.evaluate(FIELD_FOCUSED), "Nach „Ändern“ lässt sich nicht gleich tippen");
        await submitNumber(tab, TYPED);
        await tab.until("Das Feld ist wieder weg", `!${FIELD_SHOWN}`);
        const seen = await lookWhen(tab, `Die gekürzte Nummer ${MASKED} steht da`, windowSays(MASKED));
        assertSaved(seen);
        assert.ok(!allTexts(seen).includes(MASKED_BEFORE), "Die alte Nummer steht noch da");
        await assertPhoneRow(tab, { says: MASKED, button: CHANGE });
        assert.deepEqual(sentPrivateNumbers(), [{ privateNumber: TYPED }]);
        await assertFullNumberNowhere(tab);
      });
    });
  }

  test("Wird die neue Nummer gespeichert und lädt nur der Bereich danach nicht neu, steht die alte nicht mehr als gespeichert da", async () => {
    await withCustomer(saved, async (tab) => {
      await startChanging(tab);
      answerStateWith(serverError);
      await submitNumber(tab, TYPED);
      await lookWhen(tab, `„${SAVED}“ steht da`, windowSays(SAVED));
      await pause(SHORT_WAIT_MS);
      const seen = await lookWhen(tab, `„${SAVED}“ steht noch da`, windowSays(SAVED));
      assertSaved(seen);
      assert.ok(!allTexts(seen).includes(MASKED_BEFORE), "Neben „Gespeichert“ steht die alte Nummer");
      await assertPhoneRow(tab, { button: CHANGE, not: [NO_PHONE_YET, ENTER_PHONE] });
    });
  });

  test("„Abbrechen“ beim Ändern schickt nichts und zeigt wieder die gespeicherte Nummer", async () => {
    await withCustomer(saved, async (tab) => {
      await startChanging(tab);
      await typeNumber(tab, TYPED);
      await tab.evaluate(clickButton(CANCEL));
      await tab.until("Das Feld ist wieder weg", `!${FIELD_SHOWN}`);
      assert.ok(await tab.evaluate(windowSays(MASKED_BEFORE)), "Die gespeicherte Nummer fehlt");
      assert.deepEqual(sentPrivateNumbers(), []);
      await assertFullNumberNowhere(tab);
    });
  });

  test("Ein leeres Feld beim Ändern löscht die gespeicherte Nummer nicht", async () => {
    await withCustomer(saved, async (tab) => {
      await startChanging(tab);
      await submitNumber(tab, "");
      await tab.until(`„${EMPTY}“ steht da`, windowSays(EMPTY));
      assert.deepEqual(sentPrivateNumbers(), []);
    });
  });

  for (const [name, stateAfter] of [["", null], [", auch wenn der Bereich danach nicht neu lädt", serverError]]) {
    test(`„Entfernen“ löscht die Nummer, und das leere Feld ist wieder da${name}`, async () => {
      await withCustomer(saved, async (tab) => {
        await tab.until(`„${REMOVE}“ steht da`, buttonShown(REMOVE));
        if (stateAfter) answerStateWith(stateAfter);
        await tab.evaluate(clickButton(REMOVE));
        const seen = await lookWhen(tab, "Das Feld steht wieder da", FIELD_SHOWN);
        assert.ok(!allTexts(seen).includes(MASKED_BEFORE), "Die entfernte Nummer steht noch da");
        assert.doesNotMatch(allTexts(seen), NOT_SAVED);
        assert.equal(await tab.evaluate(FIELD_VALUE), "");
        await assertPhoneRow(tab, { says: NO_PHONE_YET, button: ENTER_PHONE, not: [CHANGE] });
        assert.deepEqual(sentPrivateNumbers(), [{ privateNumber: "" }]);
      });
    });
  }

  test("Scheitert das Entfernen, bleibt die Nummer stehen, und die Seite bittet um einen neuen Versuch", async () => {
    await withCustomer({ ...saved, save: storageDown }, async (tab) => {
      await tab.until(`„${REMOVE}“ steht da`, buttonShown(REMOVE));
      await tab.evaluate(clickButton(REMOVE));
      const seen = await lookWhen(tab, "Die Seite bittet um einen neuen Versuch", windowMatches(ONCE_MORE));
      assert.ok(await tab.evaluate(windowSays(MASKED_BEFORE)), "Die Nummer ist weg, obwohl sie noch gespeichert ist");
      await assertPhoneRow(tab, { says: MASKED_BEFORE, button: CHANGE });
      assert.ok(!allTexts(seen).includes(REMOVED), `„${REMOVED}“ steht da, obwohl die Nummer noch gespeichert ist`);
    });
  });
}

function failureTests() {
  test("Nimmt der Server die Nummer nicht an, erklärt die Seite das mit einem Beispiel, und die Eingabe bleibt stehen", async () => {
    await withCustomer({ save: invalidNumber }, async (tab) => {
      await typeNumber(tab, HALF_TYPED);
      const { texts: textsBefore } = await lookWhen(tab, "Das Feld steht da", FIELD_SHOWN);
      await tab.press("Enter");
      const explained = `openSheet().texts.some((text) => /\\+49 ?\\d/.test(text) && !${JSON.stringify(textsBefore)}.includes(text))`;
      const seen = await lookWhen(tab, "Ein neuer Satz nennt ein Beispiel mit +49", inPage(explained));
      assert.equal(await tab.evaluate(FIELD_VALUE), HALF_TYPED);
      assert.ok(!allTexts(seen).includes(SAVED), `„${SAVED}“ steht da, obwohl der Server abgelehnt hat`);
      assert.deepEqual(sentPrivateNumbers(), [{ privateNumber: HALF_TYPED }]);
    });
  });

  for (const [name, broken] of [["Kann der Server nicht speichern", storageDown], ["Reißt die Verbindung ab", noConnection]]) {
    test(`${name}, sagt die Seite das. Die Eingabe bleibt stehen, und der nächste Versuch gelingt`, async () => {
      await withCustomer({ save: broken }, async (tab, server) => {
        await submitNumber(tab, TYPED);
        const seen = await lookWhen(tab, "„nicht gespeichert“ steht da", windowMatches(NOT_SAVED));
        assert.match(allTexts(seen), ONCE_MORE);
        assert.ok(!allTexts(seen).includes(SAVED), `„${SAVED}“ steht neben dem Fehler`);
        assert.equal(await tab.evaluate(FIELD_VALUE), TYPED);
        answerPrivateNumberWith(server.save);
        await tab.evaluate(clickButton(SAVE));
        assertSaved(await lookWhen(tab, `Die gekürzte Nummer ${MASKED} steht da`, windowSays(MASKED)));
      });
    });
  }

  test("Ist die Anmeldung beim Speichern abgelaufen, führt die Seite zur Anmeldung und zeigt nichts mehr vom Kunden", async () => {
    await withCustomer({ save: signedOut }, async (tab) => {
      await tab.until("Das Feld steht da", FIELD_SHOWN);
      answerStateWith(signedOut);
      await submitNumber(tab, TYPED);
      await lookWhen(tab, `„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
      assert.ok(await tab.evaluate(linkIsShown(LOGIN_TARGET)), "Der Weg zur Anmeldung fehlt");
      assert.ok(await tab.evaluate(NO_SHEET), "Das Fenster liegt noch über der Anmeldung");
      await assertFullNumberNowhere(tab);
    });
  });

  for (const [name, options, act, said] of [
    ["Speichern", {}, (tab) => submitNumber(tab, TYPED), NOT_SAVED],
    ["Entfernen", { privateNumber: MASKED_BEFORE }, async (tab) => {
      await tab.until(`„${REMOVE}“ steht da`, buttonShown(REMOVE));
      await tab.evaluate(clickButton(REMOVE));
    }, ONCE_MORE],
  ]) {
    test(`Ist die Anmeldung beim ${name} abgelaufen und der Server gleich danach gestört, sagt die Seite, dass es nicht geklappt hat`, async () => {
      await withCustomer({ ...options, save: signedOut }, async (tab) => {
        await tab.until("Die Nummer des Assistenten steht da", textIsShown(NUMBER_SHOWN));
        answerStateWith(serverError);
        await act(tab);
        const seen = await lookWhen(tab, "Die Seite sagt, dass es nicht geklappt hat", windowMatches(said));
        for (const wrong of [SAVED, REMOVED]) assert.ok(!allTexts(seen).includes(wrong), `„${wrong}“ steht da, obwohl nichts geändert wurde`);
        answerStateWith(signedOut);
        await comeBackAfterAMinute(tab);
        await tab.until(`„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
      });
    });
  }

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

function keptInputTests() {
  const situations = [["beim ersten Eintragen", null, async () => {}], ["beim Ändern", MASKED_BEFORE, startChanging]];

  for (const [name, privateNumber, prepare] of situations) {
    test(`Ein Sprachwechsel ${name} löscht keine angefangene Eingabe`, async () => {
      await withCustomer({ privateNumber }, async (tab) => {
        await tab.until("Die Nummer des Assistenten steht da", textIsShown(NUMBER_SHOWN));
        await prepare(tab);
        await typeNumber(tab, HALF_TYPED);
        answerStateWith(({ language }) => account({ language, privateNumber, accountEmail: LONG_EMAIL }));
        assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
        await lookWhen(tab, "Der Bereich ist auf Englisch neu geladen", textIsShown(LONG_EMAIL));
        assert.equal(await tab.evaluate(FIELD_VALUE), HALF_TYPED);
      });
    });

    test(`Trifft die Nummer des Assistenten ${name} ein, erscheint die Rufumleitung ohne Neuladen, und die Eingabe bleibt stehen`, async () => {
      await withCustomer({ privateNumber, numberStatus: "provisioning" }, async (tab) => {
        await prepare(tab);
        await typeNumber(tab, HALF_TYPED);
        assert.equal(await tab.evaluate(windowSays(FORWARDING)), false, "Ohne Nummer des Assistenten gibt es nichts umzuleiten");
        answerStateWith(customer({ privateNumber }).state);
        await lookWhen(tab, "Der Code der Rufumleitung steht da", windowSays(CODE));
        assert.equal(await tab.evaluate(FIELD_VALUE), HALF_TYPED);
        assert.ok(await tab.evaluate(FIELD_FOCUSED), "Der Kunde kann nicht weitertippen");
        assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
      });
    });
  }
}

function forwardingTests() {
  for (const numberStatus of ["provisioning", "failed", "none"]) {
    test(`Ohne aktive Nummer (${numberStatus}) fehlt die Rufumleitung, die eigene Nummer lässt sich trotzdem eintragen`, async () => {
      await withCustomer({ numberStatus }, async (tab) => {
        const seen = await lookWhen(tab, "Das Feld für die eigene Nummer steht da", FIELD_SHOWN);
        for (const text of [FORWARDING, CODE_START, SWITCH_OFF_CODE]) assert.ok(!allTexts(seen).includes(text), `„${text}“ steht ohne Nummer da`);
      });
    });
  }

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

const VIEWS = [
  { name: "Noch keine eigene Nummer", ready: FIELD_SHOWN },
  { name: "Gespeicherte Nummer", privateNumber: MASKED_BEFORE, ready: buttonShown(CHANGE) },
  { name: "Nummer ändern", privateNumber: MASKED_BEFORE, prepare: startChanging, ready: FIELD_SHOWN },
  { name: "Leeres Feld abgeschickt", prepare: (tab) => submitNumber(tab, ""), ready: windowSays(EMPTY) },
  { name: "Abgelehnte Nummer", save: invalidNumber, prepare: (tab) => submitNumber(tab, HALF_TYPED), ready: windowSays("+49") },
  { name: "Nicht gespeichert", save: storageDown, prepare: (tab) => submitNumber(tab, TYPED), ready: windowMatches(NOT_SAVED) },
  { name: "Gerade gespeichert", prepare: (tab) => submitNumber(tab, TYPED), ready: windowSays(MASKED) },
  { name: "Rufumleitung, während niemand rangeht", zustand: "zahlung_offen", ready: windowSays(CODE) },
  { name: "Rufumleitung auf Android", userAgent: ANDROID, ready: windowSays(SET_UP_HERE) },
  { name: "Rufumleitung auf dem iPhone", userAgent: IPHONE, ready: windowSays(CODE) },
];

function viewTests() {
  for (const { name, prepare = async () => {}, ready, ...options } of VIEWS) {
    test(`${name}: EN schaltet jeden Text um`, async () => {
      await withCustomer({ size: PHONE, ...options }, async (tab) => {
        await tab.until("Der Code steht da", windowSays(CODE));
        await prepare(tab);
        const german = await lookWhen(tab, `„${name}“ ist zu sehen`, ready);
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
        assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
        const english = await lookWhen(tab, "Die englische Fassung steht", textIsShown("Help"));
        assertTranslated(english, german);
      });
    });
  }
}

describe("Neuer Kundenbereich /app: eigene Nummer und Rufumleitung", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-eigene-nummer-"));
  after(stopAccountSite);

  cardTests();
  savingTests();
  changingTests();
  failureTests();
  keptInputTests();
  forwardingTests();
  viewTests();
});
