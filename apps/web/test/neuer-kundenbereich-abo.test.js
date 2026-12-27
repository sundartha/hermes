import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  CALL, CARD_TEXT, CONNECT_TITLE, DESKTOP, IN_PAGE, LOGIN_TARGET, NUMBER_SHOWN, PAYMENT_PATH, PHONE, SKIP, account, answerStateWith,
  assertTranslated, cardSays, clickLanguage, linkIsShown, lookWhen, openPage, openWithNumber, planLineBecomes, serverError, signedOut, startAccountSite, stopAccountSite,
  textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const PERIOD_END = "14. Januar";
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
const TRY_AGAIN = "Noch einmal versuchen";
const REPORTS = "Hermes berichtet.";
const READY = "Hermes ist bereit.";
const WELCOME = "Willkommen bei Hermes.";

const ALL_MINUTES = 120;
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

const PAYMENT_LINKS_OUTSIDE_FOOTER = `(() => { ${IN_PAGE};
  const toPayment = (selector) => shownElements(selector).filter(({ href }) => href && new URL(href).pathname === ${JSON.stringify(PAYMENT_PATH)});
  return toPayment("a[href]").length - toPayment("footer a[href]").length;
})()`;
const percent = (number) => new RegExp(`(?<!\\d)${number} %`);
const cardShowsPercent = (number) => `${percent(number)}.test(${CARD_TEXT})`;
const clickButton = (label) => `[...document.querySelectorAll("button")].find((one) => one.checkVisibility() && one.innerText.trim() === ${JSON.stringify(label)})?.click()`;

function assertSays(seen, ...sentences) {
  for (const sentence of sentences) assert.ok(allTexts(seen).includes(sentence), `„${sentence}“ fehlt (gesehen: ${seen.texts.join(" | ")})`);
}

function assertSilentAbout(seen, ...sentences) {
  for (const sentence of sentences) assert.ok(!allTexts(seen).includes(sentence), `„${sentence}“ steht da (gesehen: ${seen.texts.join(" | ")})`);
}

function assertCardSays(seen, ...sentences) {
  for (const sentence of sentences) assert.ok(seen.card.includes(sentence), `„${sentence}“ fehlt in der Karte (dort steht: ${seen.card})`);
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

async function withCustomer({ size = DESKTOP, ...options }, sentence, check) {
  await withTab({ size, reply: having(options) }, async (tab) => {
    await openWithNumber(tab);
    await check(await lookWhen(tab, `„${sentence}“ steht in der Karte`, cardSays(sentence)), tab);
  });
}

function overviewTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Der Kunde sieht auf einer Seite „${REPORTS}“, seine Anrufe und die Karte mit Nummer, übriger Gesprächszeit samt Enddatum und Tarif`, async () => {
      await withCustomer({ size, remainingMinutes: MOSTLY_LEFT.minutes, calls: [CALL] }, MANAGE, (seen) => {
        assertPlanLine(seen, "Pro");
        assertSays(seen, REPORTS, CALL.recipientName);
        assertCardSays(seen, NUMBER_SHOWN, TIME_LEFT, PERIOD_END);
        assert.match(seen.card, percent(MOSTLY_LEFT.percent));
      });
    });
  }

  for (const [name, options, title] of [
    ["Laufendes Abo mit Nummer", {}, READY],
    ["Die Nummer wird noch eingerichtet", { numberStatus: "provisioning" }, WELCOME],
    ["Eine Zahlung ist offen", DUE, WELCOME],
    ["Die Gesprächszeit ist aufgebraucht", { remainingMinutes: 0 }, WELCOME],
    ["Nummer ohne Abo", WITHOUT_SUBSCRIPTION, WELCOME],
  ]) {
    test(`${name}, noch keine Anrufe: Die Überschrift ist „${title}“`, async () => {
      await withTab({ reply: having(options) }, async (tab) => {
        await openPage(tab);
        const seen = await lookWhen(tab, `„${title}“ steht da`, textIsShown(title));
        assertSilentAbout(seen, ...[REPORTS, READY, WELCOME].filter((other) => other !== title));
      });
    });
  }
}

function usageTests() {
  test("Die Gesprächszeit steht nur in Prozent da, nirgends als Minutenzahl", async () => {
    await withCustomer({}, TIME_LEFT, (seen) => {
      const labels = [...seen.links, ...seen.buttons].map(({ label }) => label ?? "");
      const counted = [...seen.texts, ...labels].filter((text) => /\b(120|73|47)\b|\d\s*min/i.test(text));
      assert.deepEqual(counted, [], "Hier steht eine Minutenzahl");
    });
  });

  test("Vorleseprogramme lesen vor, wie viel Gesprächszeit übrig ist", async () => {
    await withCustomer({}, TIME_LEFT, async (_seen, tab) => {
      const names = (await tab.readAloud("document.body")).map(({ name }) => name);
      assert.ok(names.includes(`${USUAL_PERCENT_LEFT} Prozent der Gesprächszeit übrig`), `Der Satz zur Gesprächszeit fehlt (vorgelesen: ${names.filter(Boolean).join(" | ")})`);
    });
  });

  for (const [name, remainingMinutes, expected, wrong] of [
    ["Ist noch eine Minute übrig", 1, 1, 0],
    ["Ist alles verbraucht", 0, 0, EVERYTHING_PERCENT],
    ["Ist noch nichts verbraucht", ALL_MINUTES, EVERYTHING_PERCENT, 0],
  ]) {
    test(`${name}, steht ${expected} % als übrig da und nicht ${wrong} %`, async () => {
      await withCustomer({ remainingMinutes }, TIME_LEFT, async (_seen, tab) => {
        const seen = await lookWhen(tab, `${expected} % steht in der Karte`, cardShowsPercent(expected));
        assert.doesNotMatch(seen.card, percent(wrong));
      });
    });
  }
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

  for (const [name, options] of [["", DUE], [", auch nach einer Kündigung", { ...DUE, ...CANCELS }]]) {
    test(`Ist eine Zahlung offen, sagt die Karte das, dazu, dass gerade niemand rangeht, und bietet „Klären“ an${name}`, async () => {
      await withCustomer(options, PAYMENT_DUE, (seen) => {
        assertCardSays(seen, NOBODY_ANSWERS);
        assertOpensHere(seen, RESOLVE_PAYMENT);
        assert.ok(!seen.card.includes(MANAGE), `Neben „${RESOLVE_PAYMENT}“ steht noch „${MANAGE}“`);
        assertSilentAbout(seen, "von vorn", "telefoniert noch");
      });
    });
  }

  test("Zahlung offen und gekündigt: Unter der offenen Zahlung steht auch, wann das Abo endet und dass die Nummer dann frei wird", async () => {
    await withCustomer({ ...DUE, ...CANCELS }, PAYMENT_DUE, (seen) => {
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
  for (const [name, options, line] of [["Pro", {}, "Pro"], ["Starter", STARTER, "Starter"], ["gekündigt", CANCELS, ENDS]]) {
    test(`Laufendes Abo (${name}): „${MANAGE}“ in der Karte ist ein Knopf und führt nicht mehr auf eine andere Seite`, async () => {
      await withCustomer(options, MANAGE, (seen) => {
        assertPlanLine(seen, line);
        assertOpensHere(seen, MANAGE);
        assertSilentAbout(seen, SWITCH_TO_PRO, RESOLVE_PAYMENT);
      });
    });
  }

  for (const [plan, options] of [["Pro", {}], ["Starter", STARTER]]) {
    for (const [language, lang, manage] of [["Deutsch", "de", MANAGE], ["Englisch", "en", "Manage"]]) {
      test(`${plan} auf ${language}: Die Karte nennt nur den Namen des Tarifs und keinen Betrag, denn der Kunde kann einen anderen Preis haben als die Preisliste`, async () => {
        await withTab({ lang, reply: having(options) }, async (tab) => {
          await openWithNumber(tab);
          const seen = await lookWhen(tab, `„${manage}“ steht in der Karte`, cardSays(manage));
          assertPlanLine(seen, plan);
          assert.doesNotMatch(seen.card, AMOUNT, "In der Karte steht ein Betrag");
        });
      });
    }
  }

  test("Eine Nummer ohne Abo: statt Gesprächszeit und Preis steht „Wähl deinen Tarif“ mit dem Weg zum Bezahlen da", async () => {
    await withCustomer(WITHOUT_SUBSCRIPTION, CHOOSE_PLAN, (seen) => {
      assertLeadsToPayment(seen, CHOOSE_PLAN);
      assertSilentAbout(seen, "%", "übrig", "9,99", "4,99", "null", "undefined", RESOLVE_PAYMENT, MANAGE);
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

  for (const [name, options, line] of [["laufend", {}, "Pro"], ["gekündigt", CANCELS, CANCELLED]]) {
    test(`Kennt der Server das Ende des Zeitraums nicht (${name}), steht „${line}“ ohne erfundenes Datum da`, async () => {
      await withCustomer({ ...options, currentPeriodEnd: null }, MANAGE, (seen) => {
        assertPlanLine(seen, line);
        assert.match(seen.card, percent(USUAL_PERCENT_LEFT));
        assertSilentAbout(seen, "1970", "1. Januar", "Endet am", "null", "undefined", "Invalid", "{tag}");
      });
    });
  }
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

  test("Lädt der Bereich beim Öffnen nicht, gibt es keine Karte und keine Aussage über Anrufe. Nach dem zweiten Versuch ist die Karte da", async () => {
    await withTab({ reply: serverError }, async (tab) => {
      await openPage(tab);
      const seen = await lookWhen(tab, `„${TRY_AGAIN}“ steht da`, textIsShown(TRY_AGAIN));
      assertNoCard(seen, await tab.evaluate(PAYMENT_LINKS_OUTSIDE_FOOTER));
      answerStateWith(having({}));
      await tab.evaluate(clickButton(TRY_AGAIN));
      await planLineBecomes(tab, "Pro");
    });
  });
}

const VIEWS = [
  { name: "Pro", options: {}, english: "Manage", german: MANAGE },
  { name: "Starter", options: STARTER, english: "Manage", german: MANAGE },
  { name: "alles verbraucht", options: { remainingMinutes: 0 }, english: "0%", german: NOBODY_ANSWERS },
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
  before(() => startAccountSite("neuer-kundenbereich-abo-"));
  after(stopAccountSite);

  overviewTests();
  usageTests();
  endingTests();
  planTests();
  missingDataTests();
  sessionTests();
  viewTests();
});
