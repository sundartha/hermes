import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { ANONYMOUS, HTTP, SKIP, json } from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { NO_SHEET } from "./neuer-kundenbereich-blatt.js";
import { CARD_TEXT, EMAIL, LEAVE_TAB, ONE_MINUTE_MS, RETURN_TO_TAB, WAITING_FOR_CALL, assertTranslated, callerSeen, cardSays, clickLanguage } from "./neuer-kundenbereich-im-browser.js";
import { accountPage, ZEITGRENZE_MS, EXPIRED, SERVER_ERROR, customer, SEEN, EVERYTHING_SHOWN, messageSays, button, SIGN_IN_LINK, look, shownMessage, shownAccount, click } from "./neuer-kundenbereich-nach-kauf.js";

const STATE_PATH = "/api/self-service/state";
const TYPED_EMAIL = "Richtig@Kunde.DE";
const SAVED_EMAIL = "richtig@kunde.de";
const OTHER_EMAIL = "ganz.richtig@kunde.example";
const POLLED_AGAIN = 2;
const NEXT_LOOK_AT_ACCOUNT_MS = 4000;
const CHANGE = /^(?:Ändern|Change)$/;
const SAVE = /^(?:Speichern|Save)$/;

const stateRequests = (tab) => tab.requests.filter((url) => new URL(url).pathname === STATE_PATH).length;

const { visit } = accountPage();

const EMAIL_ROW = `[...document.querySelectorAll("aside *")].findLast((one) => one.checkVisibility() && /\\S@\\S/.test(one.innerText) && one.querySelector("button"))`;
const OPEN_EMAIL_WINDOW = `[...(${EMAIL_ROW}?.querySelectorAll("button") ?? [])].find((one) => one.checkVisibility() && ${CHANGE}.test(one.innerText.trim()))`;
const EMAIL_FIELD = `[...document.querySelectorAll("dialog[open] input")].find((input) => input.checkVisibility() && /e-?mail/i.test(input.ariaLabel ?? input.labels[0]?.innerText ?? ""))`;
const FIELD_FOCUSED = `Boolean(${EMAIL_FIELD}) && document.activeElement === ${EMAIL_FIELD}`;
const typedEmail = (tab) => tab.evaluate(`${EMAIL_FIELD}?.value`);

async function openEmailWindow(tab) {
  await tab.until("In der Karte steht eine Zeile mit der E-Mail und „Ändern“", `Boolean(${OPEN_EMAIL_WINDOW})`);
  await tab.clickOn("„Ändern“ bei der E-Mail", OPEN_EMAIL_WINDOW);
  await tab.until("Ein Fenster mit einem Feld „E-Mail“ ist offen", `Boolean(${EMAIL_FIELD})`);
}

async function enterEmail(tab, email) {
  await tab.evaluate(`(() => { const input = ${EMAIL_FIELD}; input.focus(); input.value = ""; })()`);
  await tab.type(email);
}

async function saveEmail(tab, email) {
  await enterEmail(tab, email);
  await click(tab, SAVE);
}

async function closeWindowIfOpen(tab) {
  await tab.settle();
  if (!(await tab.evaluate(NO_SHEET))) await tab.press("Escape");
  await tab.until("Das Fenster ist zu", NO_SHEET);
}

function correctableCustomer(options) {
  let accountEmail = EMAIL;
  return {
    state: (language) => customer({ emailBerichtigbar: true, accountEmail, ...options })(language),
    changeEmail({ email }) {
      accountEmail = email.toLowerCase();
      return json(HTTP.ok, { email: accountEmail });
    },
  };
}

describe("Kundenbereich: Der Käufer berichtigt seine E-Mail", { skip: SKIP }, () => {
  test("„Ändern“ in der Karte öffnet das Fenster. Nach „Speichern“ steht überall die Adresse, die der Server bestätigt, und sie lässt sich noch einmal ändern", { timeout: ZEITGRENZE_MS }, async () => {
    await visit(correctableCustomer(), async ({ tab, emailRequests }) => {
      await openEmailWindow(tab);
      await saveEmail(tab, TYPED_EMAIL);
      await tab.until(`In der Karte steht „${SAVED_EMAIL}“`, cardSays(SAVED_EMAIL));
      assert.deepEqual(emailRequests, [{ method: "POST", body: { email: TYPED_EMAIL } }]);
      await closeWindowIfOpen(tab);
      await tab.until("Die alte Adresse steht nirgends mehr", `!${SEEN}.text.includes(${JSON.stringify(EMAIL)})`);

      await openEmailWindow(tab);
      await saveEmail(tab, OTHER_EMAIL);
      await tab.until(`In der Karte steht „${OTHER_EMAIL}“`, cardSays(OTHER_EMAIL));
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  test("Ein Doppelklick auf „Speichern“ schickt die Änderung nur einmal", { timeout: ZEITGRENZE_MS }, async () => {
    await visit(correctableCustomer(), async ({ tab, emailRequests }) => {
      await openEmailWindow(tab);
      await enterEmail(tab, SAVED_EMAIL);
      await tab.evaluate(`(() => { const save = ${button(SAVE)}; save.click(); save.click(); })()`);
      await tab.until(`In der Karte steht „${SAVED_EMAIL}“`, cardSays(SAVED_EMAIL));
      assert.equal(emailRequests.length, 1);
    });
  });

  for (const [what, answer, message] of [
    ["Die neue Adresse gehört zu einem anderen Konto", json(HTTP.conflict, { error: "account_exists" }), /schon ein Konto/i],
    ["Die Adresse ist schon bestätigt", json(HTTP.conflict, { error: "email_confirmed" }), /schon bestätigt/i],
    ["Der Server hält die Adresse für ungültig", json(HTTP.badRequest, { error: "email_invalid" }), /prüf|gültig/i],
    ["Der Server kann sie nicht ändern (502)", json(HTTP.badGateway, { error: "email_change_failed" }), /nicht geklappt/i],
    ["Der Server antwortet nicht", NO_ANSWER, /nicht geklappt/i],
  ]) {
    test(`${what}: Das Fenster sagt es, in der Karte bleibt die alte Adresse, und mit einer anderen klappt es danach`, { timeout: ZEITGRENZE_MS }, async () => {
      const server = correctableCustomer();
      await visit({ ...server, changeEmail: answer }, async ({ tab, answerWith }) => {
        await openEmailWindow(tab);
        await saveEmail(tab, OTHER_EMAIL);
        await shownMessage(tab, message);
        assert.equal(await tab.evaluate(cardSays(EMAIL)), true, "Die alte Adresse, mit der er sich weiter anmeldet, fehlt in der Karte");
        assert.equal(await tab.evaluate(cardSays(OTHER_EMAIL)), false, "Die abgelehnte Adresse steht in der Karte, als würde sie gelten");

        answerWith(server);
        await saveEmail(tab, SAVED_EMAIL);
        await tab.until(`In der Karte steht „${SAVED_EMAIL}“`, cardSays(SAVED_EMAIL));
        assert.equal(await tab.evaluate(messageSays(message)), false, "Die Ablehnung steht noch da, obwohl es geklappt hat");
      });
    });
  }

  for (const [what, typed] of [["ohne Eingabe", ""], ["ohne @", "richtig.kunde.example"]]) {
    test(`„Speichern“ ${what}: Es geht nichts an den Server, das Fenster bittet um eine richtige Adresse, und der Fokus steht im Feld`, { timeout: ZEITGRENZE_MS }, async () => {
      await visit(correctableCustomer(), async ({ tab, emailRequests }) => {
        await openEmailWindow(tab);
        await saveEmail(tab, typed);
        await shownMessage(tab, /prüf|gültig/i);
        assert.equal(await tab.evaluate(FIELD_FOCUSED), true, "Der Fokus steht nicht im Feld");
        assert.deepEqual(emailRequests, []);
      });
    });
  }

  test("Ist die Anmeldung beim Speichern abgelaufen, sagt die Seite das statt „nicht geklappt“ und zeigt keine Kundendaten mehr", { timeout: ZEITGRENZE_MS }, async () => {
    await visit({ ...correctableCustomer(), changeEmail: ANONYMOUS }, async ({ tab, answerWith }) => {
      await openEmailWindow(tab);
      answerWith({ state: ANONYMOUS });
      await saveEmail(tab, OTHER_EMAIL);
      const seen = await look(tab, "Das Fenster ist zu, und „Deine Anmeldung ist abgelaufen“ steht da", `${NO_SHEET} && ${EXPIRED}.test(${SEEN}.text)`);
      assert.ok(await tab.evaluate(SIGN_IN_LINK), "Der Weg zur Anmeldung fehlt");
      assert.doesNotMatch(seen.text, /nicht geklappt|\S@\S/i);
    });
  });

  test("Wartet die Seite noch auf die Nummer, stört das Nachfragen beim Tippen der neuen Adresse nicht", { timeout: ZEITGRENZE_MS }, async () => {
    await visit(correctableCustomer({ numberStatus: "provisioning" }), async ({ tab }) => {
      await openEmailWindow(tab);
      await enterEmail(tab, OTHER_EMAIL);
      const before = stateRequests(tab);
      await uhrVorstellen(tab, NEXT_LOOK_AT_ACCOUNT_MS);
      await uhrVorstellen(tab, NEXT_LOOK_AT_ACCOUNT_MS);
      assert.equal(stateRequests(tab) - before, POLLED_AGAIN, "Die Seite fragt nicht alle vier Sekunden einmal nach der Nummer");
      assert.equal(await typedEmail(tab), OTHER_EMAIL, "Die angefangene Eingabe ist weg");
      assert.equal(await tab.evaluate(FIELD_FOCUSED), true, "Der Fokus hat das Feld verlassen");
    });
  });

  test("„EN“ übersetzt Zeile und Fenster", { timeout: ZEITGRENZE_MS }, async () => {
    await visit(correctableCustomer(), async ({ tab }) => {
      await openEmailWindow(tab);
      const german = await tab.evaluate(EVERYTHING_SHOWN);
      assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
      await tab.until("„Save“ steht im Fenster", `Boolean(${button(/^Save$/)})`);
      await tab.settle();
      assertTranslated(await tab.evaluate(EVERYTHING_SHOWN), german);
    });
  });

  for (const [what, emailBerichtigbar] of [["erlaubt es nicht", false], ["sagt nichts dazu", undefined]]) {
    test(`Der Server ${what}: Die Zeile mit der E-Mail fehlt in der Karte`, { timeout: ZEITGRENZE_MS }, async () => {
      await visit({ state: customer({ emailBerichtigbar }) }, async ({ tab }) => {
        await shownAccount(tab);
        assert.equal(await tab.evaluate(cardSays("@")), false, "In der Karte steht die E-Mail, obwohl sie sich nicht ändern lässt");
      });
    });
  }
});

describe("Kundenbereich: Der Käufer ändert erst sein Handy und dann seine E-Mail, und der Kontostand lädt dazwischen nicht neu", { skip: SKIP }, () => {
  const PHONE_BEFORE = "+43 660 ••• 21";
  const PHONE_AFTER = "+49 151 ••• 23";
  const CALLER = "+4915112345623";
  const NO_PHONE = "Noch keins";
  const OPEN_PHONE_WINDOW = `(() => {
    const row = [...document.querySelectorAll("aside *")].findLast((one) => one.checkVisibility() && /Dein Handy/.test(one.innerText) && one.querySelector("button"));
    return [...(row?.querySelectorAll("button") ?? [])].find((one) => one.checkVisibility());
  })()`;
  const THAT_IS_ME = /^Ja, das bin ich$/;

  async function replacePhone({ tab, answerWith, showing }) {
    answerWith({ state: showing({ handyFenster: WAITING_FOR_CALL }) });
    await click(tab, CHANGE);
    await tab.until("Die Seite wartet auf den Anruf", `${SEEN}.text.includes("Ruf jetzt Hermes an.")`);
    answerWith({ state: showing({ handyFenster: callerSeen(CALLER) }) });
    await uhrVorstellen(tab, NEXT_LOOK_AT_ACCOUNT_MS);
    await tab.until("Die Seite fragt, ob das die Nummer des Kunden ist", `Boolean(${button(THAT_IS_ME)})`);
    answerWith({ state: SERVER_ERROR });
    await click(tab, THAT_IS_ME);
  }

  async function removePhone({ tab, answerWith }) {
    answerWith({ state: SERVER_ERROR });
    await click(tab, /^Entfernen$/);
  }

  for (const { what, change, done, stored, cardAfter } of [
    { what: "ersetzt", change: replacePhone, done: `Hermes erkennt dich an ${PHONE_AFTER}`, stored: PHONE_AFTER, cardAfter: PHONE_AFTER },
    { what: "entfernt", change: removePhone, done: "Entfernt", stored: null, cardAfter: NO_PHONE },
  ]) {
    test(`Handynummer ${what}: Nach dem Speichern der E-Mail steht die alte Handynummer nicht wieder in der Karte`, { timeout: ZEITGRENZE_MS }, async () => {
      const server = correctableCustomer({ privateNumber: PHONE_BEFORE });
      const showing = (options) => correctableCustomer({ privateNumber: PHONE_BEFORE, ...options }).state;
      const phoneAnswers = {
        connectPhone: json(HTTP.ok, { ok: true }),
        confirmPhone: json(HTTP.ok, { ok: true, privateNumber: PHONE_AFTER }),
        removePhone: json(HTTP.ok, { ok: true }),
      };
      await visit({ ...server, ...phoneAnswers }, async ({ tab, answerWith }) => {
        await tab.until("Die bisherige Handynummer steht in der Karte", cardSays(PHONE_BEFORE));
        await tab.clickOn("Knopf bei „Dein Handy“", OPEN_PHONE_WINDOW);
        await tab.until("Das Fenster „Dein Handy“ ist offen", `Boolean(${button(CHANGE)})`);
        await change({ tab, answerWith, showing });
        await tab.until(`„${done}“ steht im Fenster`, `${SEEN}.text.includes("${done}")`);
        await closeWindowIfOpen(tab);
        assert.equal(await tab.evaluate(cardSays(PHONE_BEFORE)), false, "Schon vor der E-Mail steht die alte Handynummer wieder da");

        await openEmailWindow(tab);
        await saveEmail(tab, SAVED_EMAIL);
        await tab.until(`In der Karte steht „${SAVED_EMAIL}“`, cardSays(SAVED_EMAIL));
        await uhrVorstellen(tab, NEXT_LOOK_AT_ACCOUNT_MS);
        const card = await tab.evaluate(CARD_TEXT);
        assert.ok(!card.includes(PHONE_BEFORE), `Die Karte zeigt wieder die alte Handynummer, obwohl sie ${what} ist (gesehen: ${card})`);
        assert.ok(card.includes(cardAfter), `In der Karte fehlt „${cardAfter}“ (gesehen: ${card})`);

        answerWith({ state: (language) => customer({ emailBerichtigbar: true, accountEmail: OTHER_EMAIL, privateNumber: stored })(language) });
        await closeWindowIfOpen(tab);
        await tab.evaluate(LEAVE_TAB);
        await uhrVorstellen(tab, ONE_MINUTE_MS);
        await tab.evaluate(RETURN_TO_TAB);
        await tab.until(`Kommt der Kunde zurück, steht der neue Stand mit „${OTHER_EMAIL}“ in der Karte`, cardSays(OTHER_EMAIL));
        assert.equal(await tab.evaluate(cardSays(cardAfter)), true, `Im neu geladenen Stand fehlt „${cardAfter}“ in der Karte`);
      });
    });
  }
});

const LONG_EMAIL = "vorname.nachname@beispielfirma.de";
const IPHONE = Object.freeze({ width: 402, height: 714 });
const LARGE_IPHONE = Object.freeze({ width: 440, height: 800 });
const IPAD = Object.freeze({ width: 820, height: 1106 });
const COMPUTER = Object.freeze({ width: 1440, height: 900 });
const SMALLEST_TAP_HEIGHT = 44;
const ROUNDING = 1;
const EMAIL_IN_CARD = `${EMAIL_ROW}.querySelector("p")`;
const WINDOW_LAYOUT = `(() => {
  const boxOf = (element) => {
    const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
    return { top, bottom, left, right, width, height };
  };
  const field = ${EMAIL_FIELD};
  return { field: boxOf(field), save: boxOf(${button(SAVE)}), hiddenText: field.scrollWidth - field.clientWidth };
})()`;
const EMAIL_LINES = `(() => {
  const walker = document.createTreeWalker(${EMAIL_IN_CARD}, NodeFilter.SHOW_TEXT);
  const lines = [];
  while (walker.nextNode()) {
    const { data } = walker.currentNode;
    for (let at = 0; at < data.length; at += 1) {
      const range = document.createRange();
      range.setStart(walker.currentNode, at);
      range.setEnd(walker.currentNode, at + 1);
      const [{ top, height }] = range.getClientRects();
      const line = lines.at(-1);
      if (line && Math.abs(line.top - top) < height / 2) line.text += data[at];
      else lines.push({ top, text: data[at] });
    }
  }
  return lines.map(({ text }) => text);
})()`;
const SELECTED_EMAIL = `(() => {
  getSelection().selectAllChildren(${EMAIL_IN_CARD});
  return getSelection().toString();
})()`;

async function layoutOfWindow({ size, browserLanguage }) {
  let layout;
  await visit({ ...correctableCustomer({ accountEmail: LONG_EMAIL }), size, browserLanguage }, async ({ tab }) => {
    await openEmailWindow(tab);
    await tab.settle();
    layout = await tab.evaluate(WINDOW_LAYOUT);
  });
  return layout;
}

async function withEmailInCard(accountEmail, check) {
  await visit({ ...correctableCustomer({ accountEmail }), size: IPHONE }, async ({ tab }) => {
    await tab.until("In der Karte steht eine Zeile mit der E-Mail und „Ändern“", `Boolean(${OPEN_EMAIL_WINDOW})`);
    await tab.settle();
    await check(tab);
  });
}

function assertWidth(actual, expected) {
  assert.ok(Math.abs(actual - expected) <= ROUNDING, `Das Feld ist ${actual.toFixed(1)} px breit statt ${expected} px`);
}

describe("Kundenbereich: Der Käufer sieht seine E-Mail-Adresse ganz, wenn er sie prüft und ändert", { skip: SKIP }, () => {
  for (const { size, browserLanguage, windowContentWidth } of [
    { size: IPHONE, browserLanguage: "de-DE", windowContentWidth: 362 },
    { size: IPHONE, browserLanguage: "en-US", windowContentWidth: 362 },
    { size: LARGE_IPHONE, browserLanguage: "de-DE", windowContentWidth: 400 },
    { size: LARGE_IPHONE, browserLanguage: "en-US", windowContentWidth: 400 },
  ]) {
    test(`Am Handy (${size.width} × ${size.height} px, ${browserLanguage}) füllt das Feld das Fenster, die Adresse passt ganz hinein, und „Speichern“ steht darunter`, { timeout: ZEITGRENZE_MS }, async () => {
      const { field, save, hiddenText } = await layoutOfWindow({ size, browserLanguage });
      assertWidth(field.width, windowContentWidth);
      assert.ok(save.top >= field.bottom, `„Speichern“ beginnt bei ${save.top} px, das Feld endet erst bei ${field.bottom} px`);
      assert.ok(save.height >= SMALLEST_TAP_HEIGHT, `„Speichern“ ist nur ${save.height} px hoch statt mindestens ${SMALLEST_TAP_HEIGHT} px`);
      assert.ok(hiddenText <= 0, `Von der Adresse sind ${hiddenText} px im Feld abgeschnitten`);
    });
  }

  for (const { size, browserLanguage, fieldWidth } of [
    { size: IPAD, browserLanguage: "de-DE", fieldWidth: 460 },
    { size: IPAD, browserLanguage: "en-US", fieldWidth: 501 },
    { size: COMPUTER, browserLanguage: "de-DE", fieldWidth: 460 },
    { size: COMPUTER, browserLanguage: "en-US", fieldWidth: 501 },
  ]) {
    test(`Auf iPad und Rechner (${size.width} × ${size.height} px, ${browserLanguage}) steht „Speichern“ rechts neben dem Feld`, { timeout: ZEITGRENZE_MS }, async () => {
      const { field, save } = await layoutOfWindow({ size, browserLanguage });
      assertWidth(field.width, fieldWidth);
      assert.ok(save.left >= field.right, `„Speichern“ beginnt bei ${save.left} px, das Feld endet erst bei ${field.right} px`);
      assert.ok(save.top < field.bottom && save.bottom > field.top, `„Speichern“ (${save.top} bis ${save.bottom} px) steht nicht auf der Höhe des Feldes (${field.top} bis ${field.bottom} px)`);
    });
  }

  for (const { email, lines } of [
    { email: LONG_EMAIL, lines: ["vorname.nachname", "@beispielfirma.de"] },
    { email: "vorname.nachname@beispiel-firma.de", lines: ["vorname.nachname", "@beispiel-firma.de"] },
    { email: "kunde@example.com", lines: ["kunde@example.com"] },
  ]) {
    test(`Am Handy steht ${email} in der Karte so da: ${lines.join(" / ")}`, { timeout: ZEITGRENZE_MS }, async () => {
      await withEmailInCard(email, async (tab) => {
        assert.deepEqual(await tab.evaluate(EMAIL_LINES), lines);
      });
    });
  }

  test("Sind am Handy beide Teile der Adresse zu lang für eine Zeile, beginnt trotzdem eine Zeile mit dem @, und die Seite lässt sich nicht seitlich schieben", { timeout: ZEITGRENZE_MS }, async () => {
    await withEmailInCard("maximilianefriederikevonundzuhohenlohelangenburg@kundenbuchhaltungsueddeutschland.example", async (tab) => {
      const lines = await tab.evaluate(EMAIL_LINES);
      assert.ok(lines.some((line) => line.startsWith("@")), `Keine Zeile beginnt mit „@“ (gesehen: ${lines.join(" / ")})`);
      assert.equal(await tab.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"), 0, "So viele px lässt sich die Seite seitlich schieben");
    });
  });

  test("Wer die umgebrochene Adresse in der Karte markiert, kopiert genau die Adresse, und nach „Ändern“ steht genau sie im Feld", { timeout: ZEITGRENZE_MS }, async () => {
    await withEmailInCard(LONG_EMAIL, async (tab) => {
      assert.equal(await tab.evaluate(SELECTED_EMAIL), LONG_EMAIL, "Der markierte Text ist nicht genau die Adresse");
      await openEmailWindow(tab);
      assert.equal(await typedEmail(tab), LONG_EMAIL, "Im Feld steht nicht genau die Adresse");
    });
  });
});
