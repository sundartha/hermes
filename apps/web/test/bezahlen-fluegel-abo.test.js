import { describe, test } from "node:test";
import { DESKTOP, PAYMENT_OPEN, SHOWN, SKIP, paymentPage, visibleControl } from "./bezahlseite.js";
import { ANY_PDF, CHANGE, LONGER_THAN_THE_WAY_BACK_MS, PAYMENT_FRAME, SMALL_DESKTOP, WIDEST_STACKED, assertHidesNothing, assertNeverLeftLogo, flightSoFar, managed, managingWithWing, ofWing, orderingWithWing, untilAt, untilInLogo, wait } from "./fluegel-beim-bezahlen.js";
import { FIELDS, LANGUAGES, focusOn, nameOfSize } from "./telefonat-im-browser.js";

const COMMON_PHONE = Object.freeze({ width: 390, height: 844 });
const CHANGE_IN_BOX = /^(?:Zahlungsmittel ändern|Change payment method)$/i;
const SAVE = /^Zahlungsmittel speichern$/i;
const ABORT = /^Abbrechen$/i;
const OPEN_CANCEL = /^Verträge hier kündigen$/i;
const CANCEL_NOW = /^Jetzt kündigen$/i;
const TO_PRO = /\bPro\b.*(?:wechseln|€)|(?:switch|upgrade|change).*\bPro\b/i;

const visit = paymentPage("bezahlen-fluegel-abo-");
const ordering = orderingWithWing(visit);
const managing = managingWithWing(visit);

const focusControl = (tab, pattern) => tab.evaluate(`${visibleControl(pattern)}.focus()`);

describe("/neu/app/bezahlen: In „Dein Abo“ fliegt der Flügel zum benutzten Knopf und zum neuen Zahlungsmittel", { skip: SKIP }, () => {
  for (const size of [DESKTOP, SMALL_DESKTOP]) {
    for (const [lang, browserLanguage] of Object.entries(LANGUAGES)) {
      test(`${nameOfSize(size)} (${lang}): Er landet am Wechsel zu Pro, an „Ändern“, an der Rechnung und am Knopf im Kasten zur offenen Zahlung und verdeckt nichts`, async () => {
        for (const { given, controls } of [
          { given: {}, controls: { "Wechsel zu Pro": TO_PRO, "Ändern": CHANGE, "PDF": ANY_PDF } },
          { given: managed(PAYMENT_OPEN), controls: { "Zahlungsmittel ändern im Kasten": CHANGE_IN_BOX } },
        ]) {
          await managing({ ...given, size, browserLanguage }, async ({ tab }) => {
            for (const [what, pattern] of Object.entries(controls)) {
              await tab.until(`Zu sehen ist: ${what}`, `Boolean(${visibleControl(pattern)})`);
              await focusControl(tab, pattern);
              await untilAt(tab, what, visibleControl(pattern));
              await assertHidesNothing(tab, what);
            }
            await flightSoFar(tab);
          });
        }
      });
    }
  }

  for (const size of [DESKTOP, SMALL_DESKTOP]) {
    test(`${nameOfSize(size)}: Beim Ändern des Zahlungsmittels landet er am Zahlungsfeld als Ganzem, dann am Speichern, und nach „Abbrechen“ wieder an „Ändern“`, async () => {
      await managing({ size }, async ({ tab }) => {
        await tab.evaluate(`${visibleControl(CHANGE)}.click()`);
        await tab.until("Das Zahlungsfeld und der Knopf zum Speichern stehen da", `${SHOWN}.paymentFields === 1 && ${visibleControl(SAVE)}?.disabled === false`);
        await tab.clickOn("Zahlungsfeld", PAYMENT_FRAME);
        await untilAt(tab, "Zahlungsfeld", PAYMENT_FRAME);
        await assertHidesNothing(tab, "Zahlungsfeld");
        await wait(LONGER_THAN_THE_WAY_BACK_MS);
        await untilAt(tab, "Zahlungsfeld, solange der Kunde darin ist", PAYMENT_FRAME);
        await focusControl(tab, SAVE);
        await untilAt(tab, "Speichern", visibleControl(SAVE));
        await assertHidesNothing(tab, "Speichern");
        await tab.evaluate(`${visibleControl(ABORT)}.click()`);
        await untilAt(tab, "Ändern", visibleControl(CHANGE));
        await flightSoFar(tab);
      });
    });
  }

  test("Ist der Kündigungsbereich offen, kehrt er ins Logo zurück und bleibt dort, welchen Knopf man auch benutzt", async () => {
    await managing({}, async ({ tab }) => {
      await focusControl(tab, ANY_PDF);
      await untilAt(tab, "PDF", visibleControl(ANY_PDF));
      await tab.evaluate(`${visibleControl(OPEN_CANCEL)}.click()`);
      await tab.until("Der Kündigungsbereich ist offen", `Boolean(${visibleControl(CANCEL_NOW)})`);
      await untilInLogo(tab);
      await tab.evaluate(ofWing("record()"));
      for (const pattern of [CANCEL_NOW, ANY_PDF, CHANGE]) {
        await focusControl(tab, pattern);
        await tab.settle();
      }
      await assertNeverLeftLogo(tab);
    });
  });
});

describe("/neu/app/bezahlen: Bis 1000 px Breite und bei abgeschalteten Bewegungen bleibt der Flügel im Logo", { skip: SKIP }, () => {
  for (const { what, given } of [
    { what: nameOfSize(WIDEST_STACKED), given: { size: WIDEST_STACKED } },
    { what: nameOfSize(COMMON_PHONE), given: { size: COMMON_PHONE } },
    { what: "Bewegungen abgeschaltet", given: { reducedMotion: true } },
  ]) {
    test(`${what}: Weder beim Buchen noch in „Dein Abo“ verlässt er das Logo`, async () => {
      await ordering(given, async ({ tab }) => {
        for (const which of Object.keys(FIELDS)) {
          await focusOn(tab, which);
          await tab.settle();
        }
        await assertNeverLeftLogo(tab);
      });
      await managing(given, async ({ tab }) => {
        for (const pattern of [CHANGE, ANY_PDF]) {
          await focusControl(tab, pattern);
          await tab.settle();
        }
        await assertNeverLeftLogo(tab);
      });
    });
  }
});
