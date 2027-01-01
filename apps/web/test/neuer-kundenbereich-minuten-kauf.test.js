import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { widerrufZustimmung } from "../../../src/i18n/widerruf-zustimmung-text.ts";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { WINDOW_OPEN, tapClose, tapInto, windowSays } from "./neuer-kundenbereich-blatt.js";
import {
  IN_PAGE, SKIP,
  account, answerMinutePackOrdersWith, answerStateWith, cardSays, json, minutePackOrders, openPage, serverError, signedOut, startAccountSite, stopAccountSite, withTab,
} from "./neuer-kundenbereich-im-browser.js";
import { bankAsksForApproval, finishApproval } from "./stripe-attrappe.js";

const HTTP_OK = 200;
const HTTP_PAYMENT_REQUIRED = 402;
const HTTP_CONFLICT = 409;
const OPENER = "Minuten dazubuchen";
const BUY_MEDIUM = "30 Minuten für 12,99 € kaufen";
const BUY_LARGE = "60 Minuten für 22,99 € kaufen";
const NOTHING_CHARGED = "Abgebucht wurde nichts.";
const ADDED = "sind da, du kannst sie sofort nutzen";
const SECRET = "pi_minuten_secret_freigabe";
const NEW_CONSENT = "Neuer Wortlaut zum Widerruf.";
const UNTIL_THE_NEXT_LOOK_MS = 3000;
const PACKS = [
  { slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false },
  { slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true },
  { slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false },
];

const DONE = json(HTTP_OK, { status: "done", minutes: 30 });
const PROCESSING = json(HTTP_OK, { status: "processing" });
const NEEDS_APPROVAL = json(HTTP_OK, { status: "requires_action", clientSecret: SECRET, publishableKey: "pk_test_attrappe" });
const DECLINED = json(HTTP_PAYMENT_REQUIRED, { error: "payment_failed" });
const conflict = (error, more) => json(HTTP_CONFLICT, { error, ...more });

const customer = (options) => ({ language }) =>
  account({ language, planSlug: "starter", includedMinutes: 25, remainingMinutes: 5, minutePacks: { packs: PACKS, zustimmung: widerrufZustimmung(language) }, ...options });
const withCustomer = (given, check) => withTab({ reply: customer(), reducedMotion: true, ...given }, check);
const inPage = (expression) => `(() => { ${IN_PAGE}; const sheet = document.querySelector("dialog[open]"); return ${expression}; })()`;
const button = (name) => inPage(`boxOf(shownButton(${JSON.stringify(name)}))`);
const CONSENT = inPage(`boxOf(sheet.querySelector('input[type="checkbox"]'))`);
const CONSENT_TICKED = inPage(`sheet.querySelector('input[type="checkbox"]').checked`);
const LARGE_PACK = inPage(`boxOf([...sheet.querySelectorAll("label")].find((label) => oneLine(label.innerText).includes("60 Minuten")))`);
const intoView = (name) => inPage(`shownButton(${JSON.stringify(name)}).scrollIntoView({ block: "center" })`);

async function tap(tab, name) {
  await tab.evaluate(intoView(name));
  await tab.settle();
  await tapInto(tab, await tab.evaluate(button(name)));
}

async function openPacks(tab) {
  await openPage(tab);
  await tab.until(`Der Knopf „${OPENER}“ steht in der Karte`, cardSays(OPENER));
  await tap(tab, OPENER);
  await tab.until("Das Fenster mit den Paketen ist offen", WINDOW_OPEN);
  await tab.settle();
}

async function agree(tab) {
  await tapInto(tab, await tab.evaluate(CONSENT));
}

async function orderPack(tab, name = BUY_MEDIUM) {
  await openPacks(tab);
  await agree(tab);
  await tap(tab, name);
}

function purchases() {
  test("Nach dem Kauf stehen die Minuten da, und die Karte zeigt die neue Gesprächszeit", async () => {
    await withCustomer({ reducedMotion: false }, async (tab) => {
      await openPacks(tab);
      answerMinutePackOrdersWith(DONE);
      answerStateWith(customer({ includedMinutes: 55, remainingMinutes: 35 }));
      await agree(tab);
      await tap(tab, BUY_MEDIUM);
      await tab.until("Die 30 Minuten sind da", `${windowSays("30 Minuten")} && ${windowSays(ADDED)} && ${windowSays("Sie gelten bis 14. Januar.")}`);
      await tap(tab, "Fertig");
      await tab.until("Die Karte zeigt die neue Gesprächszeit", cardSays("64 %"));
    });
  });

  test("Bestellt wird das gewählte Paket mit der Fassung der gelesenen Zustimmung", async () => {
    await withCustomer({}, async (tab) => {
      answerMinutePackOrdersWith(DONE);
      await openPacks(tab);
      await tapInto(tab, await tab.evaluate(LARGE_PACK));
      await agree(tab);
      await tap(tab, BUY_LARGE);
      await tab.until("Der Kauf ist fertig", windowSays(ADDED));
      const [{ auftrag, ...order }] = minutePackOrders();
      assert.deepEqual(order, { paket: "large", sprache: "de", zustimmung: { fassung: widerrufZustimmung("de").fassung } });
      assert.match(auftrag, /^[0-9a-f-]{36}$/);
    });
  });

  test("Ohne den Haken bei der Zustimmung wird nichts bestellt", async () => {
    await withCustomer({}, async (tab) => {
      await openPacks(tab);
      await tap(tab, BUY_MEDIUM);
      await tab.settle();
      assert.deepEqual(minutePackOrders(), []);
    });
  });

  test("Gibt der Kunde die Zahlung bei seiner Bank frei, wird dieselbe Bestellung abgeschlossen", async () => {
    await withCustomer({}, async (tab) => {
      answerMinutePackOrdersWith(NEEDS_APPROVAL, DONE);
      await orderPack(tab);
      assert.deepEqual(await bankAsksForApproval(tab), [SECRET]);
      await finishApproval(tab, { approved: true });
      await tab.until("Die Minuten sind da", windowSays(ADDED));
      const [first, second] = minutePackOrders();
      assert.equal(second.auftrag, first.auftrag);
    });
  });

  test("Wird die Zahlung noch bestätigt, kommen die Minuten später von selbst ins Fenster", async () => {
    await withCustomer({ testuhr: true }, async (tab) => {
      answerMinutePackOrdersWith(PROCESSING, DONE);
      await orderPack(tab);
      await tab.until("Der Kunde weiß, dass er nichts tun muss", windowSays("Du musst nichts tun."));
      await uhrVorstellen(tab, UNTIL_THE_NEXT_LOOK_MS);
      assert.ok(await tab.evaluate(windowSays(ADDED)), `Nach ${UNTIL_THE_NEXT_LOOK_MS} ms stehen die Minuten noch nicht im Fenster`);
      const [first, second] = minutePackOrders();
      assert.equal(second.auftrag, first.auftrag);
    });
  });

  test("Wer nach dem Kauf das Fenster schließt, kann ein weiteres Paket kaufen", async () => {
    await withCustomer({}, async (tab) => {
      answerMinutePackOrdersWith(DONE);
      await orderPack(tab);
      await tab.until("Der Kauf ist fertig", windowSays(ADDED));
      await tapClose(tab);
      await tab.until("Das Fenster ist zu", `!${WINDOW_OPEN}`);
      await tap(tab, OPENER);
      await tab.until("Die Pakete stehen wieder da", windowSays("Cent je Minute"));
      assert.equal(await tab.evaluate(CONSENT_TICKED), false, "Jeder Kauf braucht eine neue Zustimmung");
    });
  });
}

function obstacles() {
  for (const [what, answer, says] of [
    ["Lehnt die Bank die Zahlung ab", DECLINED, "Die Zahlung hat nicht geklappt."],
    ["Fehlt beim Abo das Zahlungsmittel", conflict("payment_method_missing"), "kein Zahlungsmittel hinterlegt"],
    ["Sind die Pakete gerade nicht zu haben", conflict("packs_unavailable"), "Gerade kannst du keine Minuten dazubuchen."],
  ]) {
    test(`${what}, erfährt es der Kunde und kann es neu versuchen`, async () => {
      await withCustomer({}, async (tab) => {
        answerMinutePackOrdersWith(answer, DONE);
        await orderPack(tab);
        await tab.until("Der Grund steht im Fenster", windowSays(says));
        await tap(tab, BUY_MEDIUM);
        await tab.until("Der zweite Versuch klappt", windowSays(ADDED));
        const [first, second] = minutePackOrders();
        assert.notEqual(second.auftrag, first.auftrag, "Ein neuer Versuch ist eine neue Bestellung");
      });
    });
  }

  test("Gibt der Kunde die Zahlung nicht frei, steht da, dass nichts abgebucht wurde", async () => {
    await withCustomer({}, async (tab) => {
      answerMinutePackOrdersWith(NEEDS_APPROVAL);
      await orderPack(tab);
      await bankAsksForApproval(tab);
      await finishApproval(tab, { approved: false });
      await tab.until("Der Grund steht im Fenster", `${windowSays("Deine Bank hat die Zahlung nicht freigegeben.")} && ${windowSays(NOTHING_CHARGED)}`);
    });
  });

  test("Bleibt offen, ob die Zahlung angekommen ist, zahlt der Kunde beim zweiten Tippen nicht doppelt", async () => {
    await withCustomer({}, async (tab) => {
      answerMinutePackOrdersWith(serverError(), DONE);
      await orderPack(tab);
      await tab.until("Der Kunde darf noch einmal tippen", windowSays("du zahlst nicht doppelt"));
      await tap(tab, BUY_MEDIUM);
      await tab.until("Die Minuten sind da", windowSays(ADDED));
      const [first, second] = minutePackOrders();
      assert.equal(second.auftrag, first.auftrag, "Der zweite Versuch muss dieselbe Bestellung sein");
    });
  });

  test("Hat sich der Text zum Widerruf geändert, liest der Kunde den neuen und stimmt neu zu", async () => {
    await withCustomer({}, async (tab) => {
      answerMinutePackOrdersWith(conflict("consent_outdated", { zustimmung: { text: NEW_CONSENT, fassung: "neu" } }));
      await orderPack(tab);
      await tab.until("Der neue Text steht da", windowSays(NEW_CONSENT));
      assert.equal(await tab.evaluate(CONSENT_TICKED), false);
    });
  });

  test("Ist die Anmeldung abgelaufen, schließt sich das Fenster und die Seite bittet um die Anmeldung", async () => {
    await withCustomer({}, async (tab) => {
      await openPacks(tab);
      answerMinutePackOrdersWith(signedOut());
      answerStateWith(signedOut);
      await agree(tab);
      await tap(tab, BUY_MEDIUM);
      await tab.until("Das Fenster ist zu", `!${WINDOW_OPEN}`);
    });
  });
}

describe("Minutenpaket kaufen im Kundenbereich", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);
  purchases();
  obstacles();
});
