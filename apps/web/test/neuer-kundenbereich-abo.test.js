import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  DESKTOP, IN_PAGE, LOGIN_TARGET, NUMBER_SHOWN, PAYMENT_PATH, PHONE, SKIP, SMALLEST_TOUCH_HEIGHT, SMALL_PHONE, account, answerStateWith,
  assertTranslated, clickLanguage, linkIsShown, lookWhen, openPage, openWithNumber, serverError, signedOut, startAccountSite, stopAccountSite,
  textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const PERIOD_END = "14. Januar";
const PRO_LINE = "Tarif Pro · 9,99 € im Monat";
const STARTER_LINE = "Tarif Starter · 4,99 € im Monat";
const STARTS_OVER = "dann von vorn";
const USED_UP = "Für diesen Monat aufgebraucht";
const THEN_IT_ENDS = "Dann endet dein Abo.";
const CANCELLED = "Gekündigt.";
const STILL_CALLS_UNTIL = "Hermes telefoniert noch bis zum";
const PAYMENT_DUE = "Eine Zahlung ist offen. Bis sie durch ist, telefoniert Hermes nicht.";
const RESOLVE_PAYMENT = "Zahlung klären";
const SWITCH_TO_PRO = "Auf Pro wechseln";
const CHOOSE_PLAN = "Wähl deinen Tarif";
const TRY_AGAIN = "Noch einmal versuchen";

const STARTER = Object.freeze({ planSlug: "starter", includedMinutes: 30, remainingMinutes: 11 });
const CANCELS = Object.freeze({ cancelAtPeriodEnd: true });
const DUE = Object.freeze({ zustand: "zahlung_offen" });
const WITHOUT_SUBSCRIPTION = Object.freeze({ zustand: "ohne_abo" });

const having = (options) => ({ language } = {}) => account({ language, ...options });
const allTexts = (seen) => seen.texts.join(" ");
const labelled = (seen, label) => seen.links.find(({ text }) => text.toLowerCase() === label.toLowerCase());

const PAYMENT_LINKS_OUTSIDE_FOOTER = `(() => { ${IN_PAGE};
  const toPayment = (selector) => shownElements(selector).filter(({ href }) => href && new URL(href).pathname === ${JSON.stringify(PAYMENT_PATH)});
  return toPayment("a[href]").length - toPayment("footer a[href]").length;
})()`;
const TEXT_OUTSIDE_FOOTER = `(() => { ${IN_PAGE};
  const footer = new Set(shownElements("footer, footer *").map(({ text }) => text));
  return shownTexts().filter((text) => !footer.has(text)).join(" ");
})()`;
const SCROLL_TO_CAESAR = `(() => {
  const image = [...document.images].find(({ alt }) => /caesar/i.test(alt));
  image?.scrollIntoView();
  return Boolean(image?.complete && image.naturalWidth > 0);
})()`;
const clickButton = (label) => `[...document.querySelectorAll("button")].find((one) => one.checkVisibility() && one.innerText.trim() === ${JSON.stringify(label)})?.click()`;

function assertSays(seen, ...sentences) {
  for (const sentence of sentences) assert.ok(allTexts(seen).includes(sentence), `„${sentence}“ fehlt (gesehen: ${seen.texts.join(" | ")})`);
}

function assertSilentAbout(seen, ...sentences) {
  for (const sentence of sentences) assert.ok(!allTexts(seen).includes(sentence), `„${sentence}“ steht da (gesehen: ${seen.texts.join(" | ")})`);
}

function assertLeadsToPayment(seen, label) {
  const link = labelled(seen, label);
  assert.ok(link, `Kein sichtbarer Verweis „${label}“ (gesehen: ${seen.links.map(({ text }) => text).join(" | ")})`);
  assert.equal(new URL(link.href).pathname, PAYMENT_PATH, `„${label}“ führt auf ${link.href}`);
}

async function withCustomer({ size = DESKTOP, ...options }, sentence, check) {
  await withTab({ size, reply: having(options) }, async (tab) => {
    await openWithNumber(tab);
    await check(await lookWhen(tab, `„${sentence}“ steht da`, textIsShown(sentence)), tab);
  });
}

function usageTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Der Kunde sieht, wie viel Prozent verbraucht sind, seinen Tarif mit Preis und wann es von vorn losgeht`, async () => {
      await withCustomer({ size }, PRO_LINE, (seen) => {
        assertSays(seen, "39 %", `Noch 61 % bis zum ${PERIOD_END}, ${STARTS_OVER}.`);
      });
    });
  }

  test("Der Verbrauch steht nur in Prozent da, nirgends als Minutenzahl", async () => {
    await withCustomer({}, PRO_LINE, (seen) => {
      const labels = [...seen.links, ...seen.buttons].map(({ label }) => label ?? "");
      const counted = [...seen.texts, ...labels].filter((text) => /\b(120|73|47)\b|\d\s*min/i.test(text));
      assert.deepEqual(counted, [], "Hier steht eine Minutenzahl");
    });
  });

  test("Vorleseprogramme lesen den Verbrauch als Satz vor", async () => {
    await withCustomer({}, PRO_LINE, async (_seen, tab) => {
      const names = (await tab.readAloud("document.body")).map(({ name }) => name);
      assert.ok(names.includes("39 Prozent der Gesprächszeit verbraucht"), `Der Satz zum Verbrauch fehlt (vorgelesen: ${names.filter(Boolean).join(" | ")})`);
    });
  });

  test("Ist noch eine Minute übrig, stehen 99 % da und nicht „aufgebraucht“", async () => {
    await withCustomer({ remainingMinutes: 1 }, "99 %", (seen) => {
      assertSays(seen, `Noch 1 % bis zum ${PERIOD_END}`);
      assertSilentAbout(seen, "100 %", USED_UP);
    });
  });

  test("Ist alles verbraucht, stehen 100 % und „aufgebraucht“ da statt „Noch 0 %“", async () => {
    await withCustomer({ remainingMinutes: 0 }, "100 %", (seen) => {
      assertSays(seen, USED_UP);
      assertSilentAbout(seen, "Noch 0 %");
    });
  });
}

function endingTests() {
  test("Nach der Kündigung steht da, bis wann Hermes noch telefoniert, und nicht, dass es danach von vorn losgeht", async () => {
    await withCustomer(CANCELS, THEN_IT_ENDS, (seen) => {
      assertSays(seen, `Noch 61 % bis zum ${PERIOD_END}. ${THEN_IT_ENDS}`, `${CANCELLED} ${STILL_CALLS_UNTIL} ${PERIOD_END}`);
      assertSilentAbout(seen, "von vorn", "Verlängert sich");
    });
  });

  test("Gekündigt und alles verbraucht: Die Seite verspricht weder neue Gesprächszeit noch, dass Hermes noch telefoniert", async () => {
    await withCustomer({ ...CANCELS, remainingMinutes: 0 }, "100 %", (seen) => {
      assertSays(seen, "aufgebraucht", "Gekündigt", PERIOD_END);
      assertSilentAbout(seen, "von vorn", "telefoniert noch", "Verlängert sich");
    });
  });

  for (const [name, options] of [["", DUE], [", auch nach einer Kündigung", { ...DUE, ...CANCELS }]]) {
    test(`Ist eine Zahlung offen, sagt die Seite, dass Hermes bis dahin nicht telefoniert, und führt zum Klären${name}`, async () => {
      await withCustomer(options, PAYMENT_DUE, (seen) => {
        assertLeadsToPayment(seen, RESOLVE_PAYMENT);
        assertSilentAbout(seen, STARTS_OVER, "telefoniert noch");
      });
    });
  }

  test("Ist die Zahlung durch, verschwindet „Zahlung klären“, sobald die Seite den neuen Stand holt", async () => {
    await withCustomer(DUE, PAYMENT_DUE, async (_seen, tab) => {
      answerStateWith(having({}));
      await tab.evaluate(clickLanguage("EN"));
      await tab.evaluate(clickLanguage("DE"));
      const seen = await lookWhen(tab, `„${STARTS_OVER}“ steht da`, textIsShown(STARTS_OVER));
      assertSilentAbout(seen, PAYMENT_DUE, RESOLVE_PAYMENT);
    });
  });
}

function planTests() {
  test("Im Tarif Starter führt „Auf Pro wechseln“ zur Seite zum Bezahlen", async () => {
    await withCustomer(STARTER, STARTER_LINE, (seen) => assertLeadsToPayment(seen, SWITCH_TO_PRO));
  });

  for (const [name, options, line] of [["Im Tarif Pro", {}, PRO_LINE], ["Im gekündigten Tarif Starter", { ...STARTER, ...CANCELS }, STARTER_LINE]]) {
    test(`${name} gibt es kein „${SWITCH_TO_PRO}“`, async () => {
      await withCustomer(options, line, (seen) => assertSilentAbout(seen, SWITCH_TO_PRO));
    });
  }

  for (const [name, options] of [["Pro", {}], ["Starter", STARTER], ["gekündigt", CANCELS], ["Zahlung offen", DUE]]) {
    test(`Laufendes Abo (${name}): Tarif, Zahlungsmittel und Rechnungen sind über einen Verweis im Bereich erreichbar, nicht nur im Fuß`, async () => {
      await withCustomer(options, "Zahlungsmittel", async (_seen, tab) => {
        const text = await tab.evaluate(TEXT_OUTSIDE_FOOTER);
        for (const topic of ["Tarif", "Zahlungsmittel", "Rechnungen"]) assert.ok(text.includes(topic), `„${topic}“ wird im Bereich nicht genannt: ${text}`);
        assert.ok((await tab.evaluate(PAYMENT_LINKS_OUTSIDE_FOOTER)) > 0, `Außerhalb des Fußes führt kein Verweis auf ${PAYMENT_PATH}`);
      });
    });
  }

  test("Eine Nummer ohne Abo: statt eines Verbrauchs steht „Wähl deinen Tarif“ mit dem Weg zum Bezahlen da", async () => {
    await withCustomer(WITHOUT_SUBSCRIPTION, CHOOSE_PLAN, (seen) => {
      assertLeadsToPayment(seen, CHOOSE_PLAN);
      assertSilentAbout(seen, "%", "verbraucht", "Tarif Pro", "Tarif Starter", "null", "undefined", RESOLVE_PAYMENT, SWITCH_TO_PRO);
    });
  });
}

function missingDataTests() {
  test("Kennt der Server den Verbrauch nicht, fehlt er auf der Seite, statt als 0 % dazustehen", async () => {
    await withCustomer({ remainingMinutes: null }, PRO_LINE, async (seen, tab) => {
      assertSilentAbout(seen, "%", "verbraucht", "null", "undefined", "NaN");
      const spoken = (await tab.readAloud("document.body")).filter(({ name }) => name.includes("Prozent"));
      assert.deepEqual(spoken, [], "Vorleseprogramme nennen einen Verbrauch, den der Server nicht kennt");
    });
  });

  for (const [name, options] of [["laufend", {}], ["gekündigt", CANCELS]]) {
    test(`Kennt der Server das Ende des Zeitraums nicht (${name}), steht kein erfundenes Datum da`, async () => {
      await withCustomer({ ...options, currentPeriodEnd: null }, PRO_LINE, (seen) => {
        assertSays(seen, "39 %");
        assertSilentAbout(seen, "1970", "1. Januar", "bis zum", "Verlängert sich am", "null", "undefined", "Invalid", "{tag}");
      });
    });
  }
}

function assertNothingAboutPlan(seen, linksOutsideFooter) {
  assertSilentAbout(seen, "%", "Tarif", "Zahlungsmittel", "Gekündigt");
  assert.equal(linksOutsideFooter, 0, `Ohne geladenen Bereich führt außerhalb des Fußes ein Verweis auf ${PAYMENT_PATH}`);
}

function sessionTests() {
  test("Läuft die Anmeldung ab, sind Verbrauch und Abo weg, und die Seite bietet auch keinen Tarif an", async () => {
    await withCustomer({}, PRO_LINE, async (_seen, tab) => {
      answerStateWith(signedOut);
      await tab.evaluate(clickLanguage("EN"));
      await tab.evaluate(clickLanguage("DE"));
      const seen = await lookWhen(tab, "Der Weg zur Anmeldung steht da", linkIsShown(LOGIN_TARGET));
      assertNothingAboutPlan(seen, await tab.evaluate(PAYMENT_LINKS_OUTSIDE_FOOTER));
    });
  });

  test("Lädt der Bereich beim Öffnen nicht, steht nichts über Tarif und Verbrauch da. Nach dem zweiten Versuch ist beides da", async () => {
    await withTab({ reply: serverError }, async (tab) => {
      await openPage(tab);
      const seen = await lookWhen(tab, `„${TRY_AGAIN}“ steht da`, textIsShown(TRY_AGAIN));
      assertNothingAboutPlan(seen, await tab.evaluate(PAYMENT_LINKS_OUTSIDE_FOOTER));
      answerStateWith(having({}));
      await tab.evaluate(clickButton(TRY_AGAIN));
      assertSays(await lookWhen(tab, `„${PRO_LINE}“ steht da`, textIsShown(PRO_LINE)), "39 %");
    });
  });
}

const VIEWS = [
  { name: "Pro", options: {}, english: "Pro plan · €9.99 a month", german: PRO_LINE },
  { name: "Starter", options: STARTER, english: "Starter plan · €4.99 a month", german: STARTER_LINE },
  { name: "alles verbraucht", options: { remainingMinutes: 0 }, english: "100%", german: USED_UP },
  { name: "gekündigt", options: CANCELS, english: "January 14", german: THEN_IT_ENDS },
  { name: "Zahlung offen", options: DUE, english: "Pro plan · €9.99 a month", german: PAYMENT_DUE },
  { name: "Nummer ohne Abo", options: WITHOUT_SUBSCRIPTION, english: "Choose your plan", german: CHOOSE_PLAN },
];

function viewTests() {
  for (const { name, options, english, german } of VIEWS) {
    test(`${name}: DE schaltet jeden Text um, auch Preis und Datum`, async () => {
      await withTab({ lang: "en", reply: having(options) }, async (tab) => {
        await openWithNumber(tab);
        const before = await lookWhen(tab, `„${english}“ steht da`, textIsShown(english));
        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        const seen = await lookWhen(tab, `„${german}“ steht da`, textIsShown(german));
        assertTranslated(seen, before);
        assertSilentAbout(seen, "January", "€9.99", "€4.99");
      });
    });

    test(`${name}: Bei 320, 390 und 1280 px ragt nichts heraus, und am Handy sind die Knöpfe zum Bezahlen groß genug`, async () => {
      await withCustomer({ ...options, size: SMALL_PHONE }, german, async (_seen, tab) => {
        for (const size of [SMALL_PHONE, PHONE, DESKTOP]) {
          await tab.resize(size);
          const seen = await lookWhen(tab, `${size.width} px: „${german}“ steht da`, textIsShown(german));
          assert.ok(seen.scrollWidth <= size.width, `waagrechter Überlauf: ${seen.scrollWidth} px bei ${size.width} px Breite`);
          assertSays(seen, NUMBER_SHOWN);
          if (size === DESKTOP) continue;
          const tooSmall = [RESOLVE_PAYMENT, SWITCH_TO_PRO, CHOOSE_PLAN]
            .map((label) => labelled(seen, label))
            .filter((link) => link && Math.round(link.height) < SMALLEST_TOUCH_HEIGHT)
            .map(({ text, height }) => `„${text}“ ${height} px`);
          assert.deepEqual(tooSmall, [], `${size.width} px: Diese Knöpfe sind niedriger als ${SMALLEST_TOUCH_HEIGHT} px`);
        }
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
      });
    });
  }

  test("Das Schlussbild mit der Büste von Caesar wird geladen", async () => {
    await withTab({}, async (tab) => {
      await openWithNumber(tab);
      await tab.until("Das Bild mit Caesar ist geladen", SCROLL_TO_CAESAR);
    });
  });
}

describe("Neuer Kundenbereich /neu/app: Verbrauch und Abo", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-abo-"));
  after(stopAccountSite);

  usageTests();
  endingTests();
  planTests();
  missingDataTests();
  sessionTests();
  viewTests();
});
