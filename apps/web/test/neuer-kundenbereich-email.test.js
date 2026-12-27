import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ANONYMOUS, HTTP, SKIP, json } from "./bezahlseite.js";
import { NO_ANSWER } from "./neue-seite-im-browser.js";
import { NO_SHEET } from "./neuer-kundenbereich-blatt.js";
import { EMAIL, assertTranslated, cardSays, clickLanguage } from "./neuer-kundenbereich-im-browser.js";
import { accountPage, EXPIRED, customer, SEEN, EVERYTHING_SHOWN, messageSays, button, SIGN_IN_LINK, look, shownMessage, shownAccount, click, waitUntil } from "./neuer-kundenbereich-nach-kauf.js";

const STATE_PATH = "/api/self-service/state";
const TYPED_EMAIL = "Richtig@Kunde.DE";
const SAVED_EMAIL = "richtig@kunde.de";
const OTHER_EMAIL = "ganz.richtig@kunde.example";
const POLLED_AGAIN = 2;
const CHANGE = /^(?:Ändern|Change)$/;
const SAVE = /^Speichern$/;

const stateRequests = (tab) => tab.requests.filter((url) => new URL(url).pathname === STATE_PATH).length;

const { visit } = accountPage("neuer-kundenbereich-email-");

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
  test("„Ändern“ in der Karte öffnet das Fenster. Nach „Speichern“ steht überall die Adresse, die der Server bestätigt, und sie lässt sich noch einmal ändern", async () => {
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

  test("Ein Doppelklick auf „Speichern“ schickt die Änderung nur einmal", async () => {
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
    test(`${what}: Das Fenster sagt es, in der Karte bleibt die alte Adresse, und mit einer anderen klappt es danach`, async () => {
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
    test(`„Speichern“ ${what}: Es geht nichts an den Server, das Fenster bittet um eine richtige Adresse, und der Fokus steht im Feld`, async () => {
      await visit(correctableCustomer(), async ({ tab, emailRequests }) => {
        await openEmailWindow(tab);
        await saveEmail(tab, typed);
        await shownMessage(tab, /prüf|gültig/i);
        assert.equal(await tab.evaluate(FIELD_FOCUSED), true, "Der Fokus steht nicht im Feld");
        assert.deepEqual(emailRequests, []);
      });
    });
  }

  test("Ist die Anmeldung beim Speichern abgelaufen, sagt die Seite das statt „nicht geklappt“ und zeigt keine Kundendaten mehr", async () => {
    await visit({ ...correctableCustomer(), changeEmail: ANONYMOUS }, async ({ tab, answerWith }) => {
      await openEmailWindow(tab);
      answerWith({ state: ANONYMOUS });
      await saveEmail(tab, OTHER_EMAIL);
      const seen = await look(tab, "Das Fenster ist zu, und „Deine Anmeldung ist abgelaufen“ steht da", `${NO_SHEET} && ${EXPIRED}.test(${SEEN}.text)`);
      assert.ok(await tab.evaluate(SIGN_IN_LINK), "Der Weg zur Anmeldung fehlt");
      assert.doesNotMatch(seen.text, /nicht geklappt|\S@\S/i);
    });
  });

  test("Wartet die Seite noch auf die Nummer, stört das Nachfragen beim Tippen der neuen Adresse nicht", async () => {
    await visit(correctableCustomer({ numberStatus: "provisioning" }), async ({ tab }) => {
      await openEmailWindow(tab);
      await enterEmail(tab, OTHER_EMAIL);
      const before = stateRequests(tab);
      await waitUntil(() => stateRequests(tab) >= before + POLLED_AGAIN, "Die Seite fragt nicht weiter nach der Nummer");
      assert.equal(await typedEmail(tab), OTHER_EMAIL, "Die angefangene Eingabe ist weg");
      assert.equal(await tab.evaluate(FIELD_FOCUSED), true, "Der Fokus hat das Feld verlassen");
    });
  });

  test("„EN“ übersetzt Zeile und Fenster", async () => {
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
    test(`Der Server ${what}: Die Zeile mit der E-Mail fehlt in der Karte`, async () => {
      await visit({ state: customer({ emailBerichtigbar }) }, async ({ tab }) => {
        await shownAccount(tab);
        assert.equal(await tab.evaluate(cardSays("@")), false, "In der Karte steht die E-Mail, obwohl sie sich nicht ändern lässt");
      });
    });
  }
});
