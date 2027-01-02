import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { HALF_OFF_FOR_THREE_MONTHS, SKIP, STARTER, discountedSession, paymentPage, sessionOf, shownMessage } from "./bezahlseite.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { changeAtStripe, failPaymentField } from "./stripe-attrappe.js";
import { FIELDS, SIGN, assertWholeCall, clickInto, focusOn, inCall, leaveForm, orderingOn, shownInOrder, shownNow, throughTheCall, untilShows } from "./telefonat-im-browser.js";

const NOTHING = "nichts";
const LONGER_THAN_ONE_SENTENCE_MS = 4000;
const UNTIL_THE_LAST_SENTENCE_MS = 8000;
const ONE_PICTURE_MS = 100;
const FOCUSED_AND_CLICKED = 2;

const visit = paymentPage();
const ordering = orderingOn(visit);
const COUNT_FOCUS_REPORTS = `window.focusReports = 0, addEventListener("message", ({ data }) => { if (data?.fieldEvent === "focus") window.focusReports += 1; }), true`;

async function untilRecorded(tab, wanted) {
  await untilShows(tab, wanted);
  await uhrVorstellen(tab, ONE_PICTURE_MS);
}

async function useEveryField(tab) {
  await tab.evaluate(COUNT_FOCUS_REPORTS);
  for (const which of Object.keys(FIELDS)) {
    await focusOn(tab, which);
    await uhrVorstellen(tab, ONE_PICTURE_MS);
  }
  await clickInto(tab, "payment");
  await tab.until("Das Zahlungsfeld hat beide Male gemeldet, dass der Cursor darin steht", `window.focusReports === ${FOCUSED_AND_CLICKED}`);
  await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
}

const PICTURE_IN_WORDS = `document.querySelector('main [role="img"][aria-label]').ariaLabel`;

async function assertSignAndReceiver(tab) {
  assert.equal(await shownNow(tab), SIGN);
  assert.equal(await tab.evaluate(inCall("pieceOnColumn()")), "hoerer");
  assert.match(await tab.evaluate(PICTURE_IN_WORDS), /Telefonhörer/, "Die Bildbeschreibung nennt nicht den Hörer");
}

describe("/app/bezahlen: Beim Ausfüllen telefoniert Hermes für König Midas mit der Bank", { skip: SKIP }, () => {
  test("Kein Satz wird von selbst vorgelesen, der Fokus bleibt im Feld, und die späte Meldung von Stripe über das Verlassen stört den nächsten Satz nicht", async () => {
    await ordering({}, async ({ tab }) => {
      await throughTheCall(tab, focusOn, async (number) => {
        assert.deepEqual(await tab.evaluate(inCall("announcers()")), [], `Satz ${number} unterbricht das Vorleseprogramm`);
      });
      assert.equal(await tab.evaluate(`document.activeElement === ${FIELDS.buy}`), true, "Der Fokus ist nicht mehr am Kaufknopf");
      await assertWholeCall(tab);
    });
  });

  test("Bei abgeschalteten Bewegungen wechseln die Sätze ohne Animation", async () => {
    await ordering({ reducedMotion: true }, async ({ tab }) => {
      await throughTheCall(tab, focusOn);
      await leaveForm(tab);
      await untilShows(tab, SIGN);
      assert.deepEqual(await tab.motions(), [], "Trotz abgeschalteter Bewegungen läuft eine Animation");
    });
  });
});

describe("/app/bezahlen: Das Telefonat gibt es nur beim Buchen und nur am Rechner", { skip: SKIP }, () => {
  test("Lädt das Zahlungsfeld während des Gesprächs nicht mehr, stehen neben der Störung weder Satz noch Schild", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilShows(tab, "1");
      await failPaymentField(tab);
      await shownMessage(tab);
      assert.equal(await shownNow(tab), NOTHING);
      await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
      assert.equal(await shownNow(tab), NOTHING);
    });
  });
});

describe("/app/bezahlen: Neben dem Preis nach dem Rabatt ist am Rechner kein Platz für das Telefonat", { skip: SKIP }, () => {
  const WITH_DISCOUNT = discountedSession(HALF_OFF_FOR_THREE_MONTHS);

  test("Die Bestellung nennt einen Preis nach dem Rabatt: Beim Ausfüllen erscheint kein Satz, Schild und Hörer bleiben", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ session: WITH_DISCOUNT, testuhr: true }, async ({ tab }) => {
      await useEveryField(tab);
      assert.deepEqual((await shownInOrder(tab)).order, [SIGN]);
      await assertSignAndReceiver(tab);
    });
  });

  test("Kommt der Rabatt mitten im Gespräch dazu, verschwindet der Satz, Schild und Hörer sind zurück, und kein weiterer Satz folgt", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilShows(tab, "1");
      await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
      await untilShows(tab, "2");
      await changeAtStripe(tab, WITH_DISCOUNT);
      await assertSignAndReceiver(tab);
      await uhrVorstellen(tab, LONGER_THAN_ONE_SENTENCE_MS);
      await assertSignAndReceiver(tab);
    });
  });

  test("Fällt der Rabatt weg, beginnt das Telefonat beim nächsten benutzten Feld", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ session: WITH_DISCOUNT, testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "name");
      await tab.settle();
      assert.equal(await shownNow(tab), SIGN, "Mit Rabatt steht schon ein Satz da");
      await changeAtStripe(tab, sessionOf(STARTER));
      await clickInto(tab, "email");
      await untilShows(tab, "1");
    });
  });

  test("Ohne Rabatt unterbricht eine Änderung von Stripe das Gespräch nicht", { timeout: ZEITGRENZE_MS }, async () => {
    await ordering({ testuhr: true }, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilRecorded(tab, "1");
      await changeAtStripe(tab, sessionOf(STARTER));
      await uhrVorstellen(tab, UNTIL_THE_LAST_SENTENCE_MS);
      assert.deepEqual((await shownInOrder(tab)).order, [SIGN, "1", "2", "3"]);
    });
  });
});
