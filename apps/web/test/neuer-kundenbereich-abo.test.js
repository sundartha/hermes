import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  CALL, CONNECT_TITLE, DESKTOP, LOGIN_TARGET, NUMBER_SHOWN, PAYMENT_LINKS_OUTSIDE_FOOTER, PAYMENT_PATH, PHONE, SKIP, account, answerStateWith,
  assertTranslated, cardSays, clickLanguage, linkIsShown, lookWhen, openPage, openWithNumber, signedOut, startAccountSite, stopAccountSite,
  textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const PERIOD_END = "14. Januar";
const STARTS_AGAIN = `Am ${PERIOD_END} geht es von vorn los.`;
const TIME_LEFT = "Gesprächszeit übrig";
const AMOUNT = /€|\d[.,]\d{2}(?!\d)/;
const ENDS = `Endet am ${PERIOD_END}`;
const NUMBER_IS_RELEASED = "Danach wird die Nummer frei.";
const CANCELLED = "Gekündigt";
const PAYMENT_DUE = "Zahlung offen";
const NOBODY_ANSWERS = "Gerade geht hier niemand ran.";
const MANAGE = "Verwalten";
const RESOLVE_PAYMENT = "Klären";
const SWITCH_TO_PRO = "Auf Pro wechseln";
const CHOOSE_PLAN = "Wähl deinen Tarif";
const REPORTS = "Hermes berichtet.";
const READY = "Hermes ist bereit.";
const WELCOME = "Willkommen bei Hermes.";

const EVERYTHING_PERCENT = 100;
const MOSTLY_LEFT = Object.freeze({ minutes: 103, percent: 86 });
const USUAL_PERCENT_LEFT = 61;

const STARTER = Object.freeze({ planSlug: "starter", includedMinutes: 30, remainingMinutes: 11 });
const CANCELS = Object.freeze({ cancelAtPeriodEnd: true });
const DUE = Object.freeze({ zustand: "zahlung_offen" });
const WITHOUT_SUBSCRIPTION = Object.freeze({ zustand: "ohne_abo" });

const having = (options) => ({ language } = {}) => account({ language, ...options });
const allTexts = (seen) => seen.texts.join(" ");
const labelled = (links, label) => links.find(({ text }) => text.toLowerCase() === label.toLowerCase());

const percent = (number) => new RegExp(`(?<!\\d)${number} %`);

function assertSays(seen, ...sentences) {
  for (const sentence of sentences) assert.ok(allTexts(seen).includes(sentence), `„${sentence}“ fehlt (gesehen: ${seen.texts.join(" | ")})`);
}

function assertSilentAbout(seen, ...sentences) {
  for (const sentence of sentences) assert.ok(!allTexts(seen).includes(sentence), `„${sentence}“ steht da (gesehen: ${seen.texts.join(" | ")})`);
}

function assertCardSays(seen, ...sentences) {
  for (const sentence of sentences) assert.ok(seen.card.includes(sentence), `„${sentence}“ fehlt in der Karte (dort steht: ${seen.card})`);
}

function assertTitle(seen, title) {
  assertSays(seen, title);
  assertSilentAbout(seen, ...[REPORTS, READY, WELCOME].filter((other) => other !== title));
}

function assertPlanLine(seen, line) {
  assert.equal(seen.planLine, line, "In der Tarifzeile der Karte steht etwas anderes");
}

function assertLeadsToPayment(seen, label) {
  const link = labelled(seen.cardLinks, label);
  assert.ok(link, `In der Karte ist kein Verweis „${label}“ (dort: ${seen.cardLinks.map(({ text }) => text).join(" | ")})`);
  assert.equal(new URL(link.href).pathname, PAYMENT_PATH, `„${label}“ führt auf ${link.href}`);
}

function assertOpensHere(seen, label) {
  const inCard = seen.cardButtons.map(({ text }) => text);
  assert.ok(inCard.includes(label), `In der Karte ist kein Knopf „${label}“ (dort: ${inCard.join(" | ")})`);
  assert.equal(labelled(seen.cardLinks, label), undefined, `„${label}“ führt noch auf eine andere Seite`);
}

function assertOffersToResolve(seen) {
  assertCardSays(seen, NOBODY_ANSWERS);
  assertOpensHere(seen, RESOLVE_PAYMENT);
  assert.ok(!seen.card.includes(MANAGE), `Neben „${RESOLVE_PAYMENT}“ steht noch „${MANAGE}“`);
  assertSilentAbout(seen, "von vorn", "telefoniert noch");
}

async function withCustomer({ size = DESKTOP, ...options }, sentence, check) {
  await withTab({ size, reply: having(options) }, async (tab) => {
    await openWithNumber(tab);
    await check(await lookWhen(tab, `„${sentence}“ steht in der Karte`, cardSays(sentence)), tab);
  });
}

function overviewTests() {
  test(`Auf dem Handy sieht der Kunde auf einer Seite „${REPORTS}“, seine Anrufe und die Karte mit Nummer, übriger Gesprächszeit samt Enddatum und Tarif`, async () => {
    await withCustomer({ size: PHONE, remainingMinutes: MOSTLY_LEFT.minutes, calls: [CALL] }, MANAGE, (seen) => {
      assertPlanLine(seen, "Pro");
      assertSays(seen, REPORTS, CALL.recipientName);
      assertCardSays(seen, NUMBER_SHOWN, TIME_LEFT, PERIOD_END);
      assert.match(seen.card, percent(MOSTLY_LEFT.percent));
    });
  });

  test("Pro ohne Anrufe: Hermes ist bereit, und die Karte nennt Tarif und Gesprächszeit", async (context) => {
    await withCustomer({}, MANAGE, async (seen, tab) => {
      await context.test(`Die Überschrift ist „${READY}“`, () => assertTitle(seen, READY));
      await context.test("Die Gesprächszeit steht nur in Prozent da, nirgends als Minutenzahl", () => {
        const labels = [...seen.links, ...seen.buttons].map(({ label }) => label ?? "");
        const counted = [...seen.texts, ...labels].filter((text) => /\b(120|73|47)\b|\d\s*min/i.test(text));
        assert.match(seen.card, percent(USUAL_PERCENT_LEFT));
        assert.deepEqual(counted, [], "Hier steht eine Minutenzahl");
      });
      await context.test("Vorleseprogramme lesen vor, wie viel Gesprächszeit übrig ist", async () => {
        const names = (await tab.readAloud("document.body")).map(({ name }) => name);
        assert.ok(names.includes(`${USUAL_PERCENT_LEFT} Prozent der Gesprächszeit übrig`), `Der Satz zur Gesprächszeit fehlt (vorgelesen: ${names.filter(Boolean).join(" | ")})`);
      });
      await context.test("Die Karte nennt nur den Namen des Tarifs und keinen Betrag", () => {
        assertPlanLine(seen, "Pro");
        assert.doesNotMatch(seen.card, AMOUNT, "In der Karte steht ein Betrag");
      });
      await context.test("Die Karte bietet weder einen anderen Tarif noch „Klären“ an", () => assertSilentAbout(seen, SWITCH_TO_PRO, RESOLVE_PAYMENT));
    });
  });

  test(`Die Nummer wird noch eingerichtet, noch keine Anrufe: Die Überschrift ist „${WELCOME}“`, async () => {
    await withTab({ reply: having({ numberStatus: "provisioning" }) }, async (tab) => {
      await openPage(tab);
      assertTitle(await lookWhen(tab, `„${WELCOME}“ steht da`, textIsShown(WELCOME)), WELCOME);
    });
  });
}

function usageTests() {
  test("Die Gesprächszeit ist aufgebraucht: Die Karte nennt 0 % und sagt, wann es von vorn losgeht", async (context) => {
    await withCustomer({ remainingMinutes: 0 }, NOBODY_ANSWERS, async (seen) => {
      await context.test("0 % sind übrig, nicht 100 %", () => {
        assert.match(seen.card, percent(0));
        assert.doesNotMatch(seen.card, percent(EVERYTHING_PERCENT));
      });
      await context.test(`„${STARTS_AGAIN}“ steht da`, () => assertCardSays(seen, STARTS_AGAIN));
      await context.test(`Ohne Gesprächszeit ist die Überschrift „${WELCOME}“`, () => assertTitle(seen, WELCOME));
    });
  });
}

function endingTests() {
  test("Nach der Kündigung steht da, wann das Abo endet und dass die Nummer danach frei wird, und nichts von einer Verlängerung", async () => {
    await withCustomer(CANCELS, ENDS, (seen) => {
      assertCardSays(seen, NUMBER_IS_RELEASED);
      assertSilentAbout(seen, "von vorn", "Verlängert sich");
    });
  });

  test("Gekündigt und alles verbraucht: Die Seite verspricht weder neue Gesprächszeit noch, dass Hermes noch telefoniert", async () => {
    await withCustomer({ ...CANCELS, remainingMinutes: 0 }, ENDS, (seen) => {
      assertCardSays(seen, NOBODY_ANSWERS, NUMBER_IS_RELEASED);
      assertSilentAbout(seen, "von vorn", "telefoniert noch", "Verlängert sich");
    });
  });

  test("Ist eine Zahlung offen, sagt die Karte das, dazu, dass gerade niemand rangeht, und bietet „Klären“ an", async (context) => {
    await withCustomer(DUE, PAYMENT_DUE, async (seen) => {
      await context.test("Die Karte bietet „Klären“ statt „Verwalten“ an", () => assertOffersToResolve(seen));
      await context.test(`Mit offener Zahlung ist die Überschrift „${WELCOME}“`, () => assertTitle(seen, WELCOME));
    });
  });

  test("Zahlung offen und gekündigt: Die Karte bietet weiter „Klären“ an, und unter der offenen Zahlung steht, wann das Abo endet und dass die Nummer dann frei wird", async () => {
    await withCustomer({ ...DUE, ...CANCELS }, PAYMENT_DUE, (seen) => {
      assertOffersToResolve(seen);
      const [, afterPayment] = seen.card.split(PAYMENT_DUE);
      assert.match(afterPayment, /14\. Januar.*Nummer frei/, `Nach „${PAYMENT_DUE}“ fehlt das Ende des Abos (in der Karte steht: ${seen.card})`);
    });
  });

  test("Ist die Zahlung durch, zeigt die Karte wieder den Tarif statt „Zahlung offen“, sobald die Seite den neuen Stand holt", async () => {
    await withCustomer(DUE, PAYMENT_DUE, async (_seen, tab) => {
      answerStateWith(having({}));
      await tab.evaluate(clickLanguage("EN"));
      await tab.evaluate(clickLanguage("DE"));
      const seen = await lookWhen(tab, `„${MANAGE}“ steht in der Karte`, cardSays(MANAGE));
      assertPlanLine(seen, "Pro");
      assertSilentAbout(seen, PAYMENT_DUE, RESOLVE_PAYMENT, NOBODY_ANSWERS);
    });
  });
}

function planTests() {
  test("Starter auf Englisch: Die Karte nennt nur den Namen des Tarifs und keinen Betrag, denn der Kunde kann einen anderen Preis haben als die Preisliste", async () => {
    await withTab({ lang: "en", reply: having(STARTER) }, async (tab) => {
      await openWithNumber(tab);
      const seen = await lookWhen(tab, "„Manage“ steht in der Karte", cardSays("Manage"));
      assertPlanLine(seen, "Starter");
      assert.doesNotMatch(seen.card, AMOUNT, "In der Karte steht ein Betrag");
    });
  });

  test("Eine Nummer ohne Abo: statt Gesprächszeit und Preis steht „Wähl deinen Tarif“ mit dem Weg zum Bezahlen da", async (context) => {
    await withCustomer(WITHOUT_SUBSCRIPTION, CHOOSE_PLAN, async (seen) => {
      await context.test(`„${CHOOSE_PLAN}“ führt zum Bezahlen`, () => assertLeadsToPayment(seen, CHOOSE_PLAN));
      await context.test("Gesprächszeit, Preis und „Verwalten“ stehen nicht da", () => assertSilentAbout(seen, "%", "übrig", "9,99", "4,99", "null", "undefined", RESOLVE_PAYMENT, MANAGE));
      await context.test(`Ohne Abo ist die Überschrift „${WELCOME}“`, () => assertTitle(seen, WELCOME));
    });
  });
}

function missingDataTests() {
  test("Kennt der Server die Gesprächszeit nicht, fehlt sie auf der Seite, statt als 0 % dazustehen", async () => {
    await withCustomer({ remainingMinutes: null }, MANAGE, async (seen, tab) => {
      assertSilentAbout(seen, "%", "übrig", "null", "undefined", "NaN");
      const spoken = (await tab.readAloud("document.body")).filter(({ name }) => name.includes("Prozent"));
      assert.deepEqual(spoken, [], "Vorleseprogramme nennen eine Gesprächszeit, die der Server nicht kennt");
    });
  });

  test(`Kennt der Server bei einem gekündigten Abo das Ende des Zeitraums nicht, steht „${CANCELLED}“ ohne erfundenes Datum da`, async () => {
    await withCustomer({ ...CANCELS, currentPeriodEnd: null }, MANAGE, (seen) => {
      assertPlanLine(seen, CANCELLED);
      assert.match(seen.card, percent(USUAL_PERCENT_LEFT));
      assertSilentAbout(seen, "1970", "1. Januar", "Endet am", "null", "undefined", "Invalid", "{tag}");
    });
  });
}

function assertNoCard(seen, linksOutsideFooter) {
  assert.equal(seen.area, false, "Die Karte ist zu sehen");
  assertSilentAbout(seen, "%", "übrig", "9,99", MANAGE, CHOOSE_PLAN, REPORTS, READY, CONNECT_TITLE);
  assert.equal(linksOutsideFooter, 0, `Ohne geladenen Bereich führt außerhalb des Fußes ein Verweis auf ${PAYMENT_PATH}`);
}

function sessionTests() {
  test("Läuft die Anmeldung ab, ist die Karte weg, und die Seite bietet auch keinen Tarif an", async () => {
    await withCustomer({}, MANAGE, async (_seen, tab) => {
      answerStateWith(signedOut);
      await tab.evaluate(clickLanguage("EN"));
      await tab.evaluate(clickLanguage("DE"));
      const seen = await lookWhen(tab, "Der Weg zur Anmeldung steht da", linkIsShown(LOGIN_TARGET));
      assertNoCard(seen, await tab.evaluate(PAYMENT_LINKS_OUTSIDE_FOOTER));
    });
  });
}

const VIEWS = [
  { name: "Pro", options: {}, english: "Manage", german: MANAGE },
  { name: "gekündigt", options: CANCELS, english: "January 14", german: ENDS },
  { name: "Zahlung offen und gekündigt", options: { ...DUE, ...CANCELS }, english: "January 14", german: PAYMENT_DUE },
  { name: "Nummer ohne Abo", options: WITHOUT_SUBSCRIPTION, english: "Choose your plan", german: CHOOSE_PLAN },
];

function viewTests() {
  for (const { name, options, english, german } of VIEWS) {
    test(`${name}: DE schaltet jeden Text um, auch das Datum`, async () => {
      await withTab({ lang: "en", reply: having(options) }, async (tab) => {
        await openWithNumber(tab);
        const before = await lookWhen(tab, `„${english}“ steht in der Karte`, cardSays(english));
        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        const seen = await lookWhen(tab, `„${german}“ steht in der Karte`, cardSays(german));
        assertTranslated(seen, before);
        assertSilentAbout(seen, "January", "€9.99", "€4.99");
      });
    });
  }
}

describe("Neuer Kundenbereich /app: Karte mit Gesprächszeit und Abo", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  overviewTests();
  usageTests();
  endingTests();
  planTests();
  missingDataTests();
  sessionTests();
  viewTests();
});
