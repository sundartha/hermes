import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import * as api from "../src/lib/api.js";
import {
  ANSWERS, BROWSER_IS_AT_LOGIN, CALL, COUNTRY_LABEL, DESKTOP, EMAIL, GATEWAY, HELP_TARGET, IN_PAGE, LEAVE_TAB, LOGIN_TARGET, NUMBER, NUMBER_SHOWN, ONE_MINUTE_MS, PAGE,
  PHONE, RETURN_TO_TAB, SIGNED_OUT_PATH, SKIP, TAB_AND_CLOCK, CARD_TEXT, account, answerLogoutWith,
  answerStateWith, assertTranslated, cardSays, clickLanguage, comeBackAfterAMinute, countryIsShown, linkIsShown, loggedOut, loggedOutVia, loginRequests, logoutCount, lookWhen,
  noConnection, oneLine, openPage, serverError, signedOut, siteOrigin, startAccountSite, stateRequests, stopAccountSite, textIsShown, WEBSITE, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const SETTING_UP = "Deine Nummer wird eingerichtet.";
const FAILED = "Wir konnten deine Nummer nicht einrichten.";
const NONE = "Deinem Konto ist noch keine Nummer zugeteilt.";
const NOBODY_ANSWERS = "Gerade geht hier niemand ran.";
const PAYMENT_DUE = `${NOBODY_ANSWERS} Eine Zahlung ist offen.`;
const TIME_USED_UP = `${NOBODY_ANSWERS} Deine Gesprächszeit ist aufgebraucht.`;
const EXPIRED = "Deine Anmeldung ist abgelaufen";
const TRY_AGAIN = "Noch einmal versuchen";
const TRY_AGAIN_EN = "Try again";
const SIGN_OUT = "Abmelden";

const FAST_POLL_MS = 4000;
const SLOW_POLL_MS = 30_000;
const LAST_FAST_ATTEMPT = 90;
const LONG_AFTER = 5000;
const LONGER_THAN_ONE_POLL_MS = 5500;
const AT_ONCE_MS = 2000;
const SHORT_WAIT_MS = 400;
const CHECK_EVERY_MS = 40;
const SHORTEST_SENTENCE = 20;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const having = (options) => ({ language } = {}) => account({ language, ...options });
const provisioning = having({ numberStatus: "provisioning" });
const failed = having({ numberStatus: "failed" });

const RESTORED_FROM_CACHE = `dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`;

const usableButton = (label) => `[...document.querySelectorAll("button")].find((one) => one.checkVisibility() && !one.disabled && one.innerText.trim() === ${JSON.stringify(label)})`;
const buttonIsUsable = (label) => `Boolean(${usableButton(label)})`;
const clickButton = (label) => `(() => { const button = ${usableButton(label)}; button?.click(); return Boolean(button); })()`;
const CONTACT_IN_CARD = `(() => { ${IN_PAGE};
  return shownElements("aside a[href]").some((link) => link.href === ${JSON.stringify(HELP_TARGET)});
})()`;
const TEXT_IN_DOCUMENT_EVEN_HIDDEN = `(() => {
  const page = document.body.cloneNode(true);
  page.querySelectorAll("script, style, noscript").forEach((element) => element.remove());
  return page.textContent;
})()`;
const PLAN_IN_DOCUMENT_EVEN_HIDDEN = `document.getElementById("kb-abo-wert").textContent`;
const TEXTS_OUTSIDE_FOOTER = `(() => { ${IN_PAGE};
  const footer = new Set(shownElements("footer, footer *").map(({ text }) => text));
  return shownTexts().filter((text) => !footer.has(text));
})()`;

const LAST_VIEW = "zuletztGesehen";
const REMEMBER_LAST_VIEW = `if (location.pathname === "${PAGE}") {
  ${IN_PAGE}
  addEventListener("pagehide", () => sessionStorage.setItem("${LAST_VIEW}", JSON.stringify(whatIsShown())));
}`;

const copyButtons = (seen) => seen.buttons.filter(({ text }) => /kopieren|copy/i.test(text));
const allTexts = (seen) => seen.texts.join(" ");

function assertNoCustomerData(seen) {
  assert.equal(seen.area, false, "Der Kundenbereich ist noch zu sehen");
  assert.ok(!allTexts(seen).includes(NUMBER_SHOWN), "Die Nummer des Kunden steht noch da");
  assert.ok(!allTexts(seen).includes(EMAIL), "Die E-Mail des Kunden steht noch da");
}

function assertNotSentToLogin(tab, why) {
  assert.equal(loginRequests(tab), 0, `Der Browser wurde zur Anmeldung geschickt, obwohl ${why}`);
}

function assertFooterShown(seen) {
  assert.ok(seen.footerLinks.length > 0, "Der Fuß ist nicht zu sehen");
}

async function openUntil(tab, what, condition) {
  await openPage(tab);
  return lookWhen(tab, what, condition);
}

async function untilNextStateRequest(tab, action) {
  const before = stateRequests(tab);
  await action();
  const end = Date.now() + LONGER_THAN_ONE_POLL_MS;
  while (stateRequests(tab) === before && Date.now() < end) await pause(CHECK_EVERY_MS);
  assert.ok(stateRequests(tab) > before, "Die Seite fragt den Server nicht noch einmal");
  await pause(SHORT_WAIT_MS);
}

function pollDelayTests() {
  const running = ["aktiv", "zahlung_offen"];
  const withoutNumber = ["provisioning", "failed", "none"];
  const state = (zustand, numberStatus) => ({ subscription: { zustand }, agent: { numberStatus, number: numberStatus === "active" ? NUMBER : "" } });
  const rows = [
    ...running.flatMap((zustand) => withoutNumber.flatMap((status) => [
      [zustand, status, 1, FAST_POLL_MS],
      [zustand, status, LAST_FAST_ATTEMPT, FAST_POLL_MS],
      [zustand, status, LAST_FAST_ATTEMPT + 1, SLOW_POLL_MS],
      [zustand, status, LONG_AFTER, SLOW_POLL_MS],
    ])),
    ...running.flatMap((zustand) => [1, LAST_FAST_ATTEMPT + 1].map((attempt) => [zustand, "active", attempt, null])),
    ...["ohne_abo", "beendet"].flatMap((zustand) => ["none", "provisioning", "active"].map((status) => [zustand, status, 1, null])),
  ];

  test("Wie lange die Seite wartet, bis sie wieder nach der Nummer fragt: 90-mal 4 s, danach ohne Ende alle 30 s, nur bei laufendem Abo ohne Nummer", () => {
    assert.equal(typeof api.numberPollDelayMs, "function", "lib/api.js hat noch keine Funktion numberPollDelayMs(zustand, versuch)");
    for (const [zustand, status, attempt, expected] of rows) {
      assert.equal(api.numberPollDelayMs(state(zustand, status), attempt), expected, `Abo ${zustand}, Nummer ${status}, Versuch ${attempt}`);
    }
  });

  test("Ohne Zustand vom Server gibt es nichts nachzuladen", () => {
    assert.equal(typeof api.numberPollDelayMs, "function", "lib/api.js hat noch keine Funktion numberPollDelayMs(zustand, versuch)");
    assert.equal(api.numberPollDelayMs(null, 1), null);
  });
}

function arrivalTests() {
  test("Wird die Nummer noch eingerichtet, sagt die Seite das und zeigt sie ohne Neuladen, sobald sie da ist", async () => {
    await withTab({ size: PHONE, reply: provisioning }, async (tab) => {
      const waiting = await openUntil(tab, `„${SETTING_UP}“ steht in der Karte`, cardSays(SETTING_UP));
      assert.deepEqual(copyButtons(waiting), [], "Ohne Nummer gibt es nichts zu kopieren");
      assert.ok(!allTexts(waiting).includes(ANSWERS), `Ohne Nummer steht „${ANSWERS}“ da`);

      answerStateWith(account);
      const arrived = await lookWhen(tab, "Die Nummer erscheint von selbst in der Karte", cardSays(NUMBER_SHOWN));
      const besideNumber = await tab.evaluate(`(() => { ${IN_PAGE}; return shownElements("aside button"); })()`);
      assert.equal(copyButtons({ buttons: besideNumber }).length, 1, "Zur Nummer fehlt der Kopierknopf");
      assert.ok(!allTexts(arrived).includes(SETTING_UP), `„${SETTING_UP}“ steht noch neben der fertigen Nummer`);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  test("Trifft die Nummer ein, erscheint ihr Land ohne Neuladen mit. Läuft danach die Anmeldung ab, ist es weg", async () => {
    await withTab({ reply: provisioning, beforeScripts: [TAB_AND_CLOCK] }, async (tab) => {
      await openUntil(tab, `„${SETTING_UP}“ steht da`, textIsShown(SETTING_UP));
      assert.doesNotMatch(await tab.evaluate(CARD_TEXT), COUNTRY_LABEL, "Ohne Nummer steht schon etwas zu ihrem Land da");

      answerStateWith(account);
      await tab.until("Mit der Nummer erscheint ihr Land", `${textIsShown(NUMBER_SHOWN)} && ${countryIsShown("de", "US")}`);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");

      answerStateWith(signedOut);
      await comeBackAfterAMinute(tab);
      await lookWhen(tab, `„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
      const left = await tab.evaluate(TEXT_IN_DOCUMENT_EVEN_HIDDEN);
      assert.doesNotMatch(left, /\bUSA\b/, "Das Land der Nummer steht ohne Anmeldung noch im Dokument");
      assert.ok(!left.includes(NUMBER_SHOWN), "Die Nummer steht ohne Anmeldung noch im Dokument");
    });
  });

  for (const [name, broken] of [["antwortet der Server einmal mit 500", serverError], ["reißt die Verbindung einmal ab", noConnection]]) {
    test(`Beim Warten auf die Nummer ${name}: Die Anzeige bleibt stehen, und die Nummer erscheint danach trotzdem`, async () => {
      await withTab({ reply: provisioning }, async (tab) => {
        await openUntil(tab, `„${SETTING_UP}“ steht da`, textIsShown(SETTING_UP));
        await untilNextStateRequest(tab, () => answerStateWith(broken));
        const during = await tab.evaluate(TEXTS_OUTSIDE_FOOTER);
        assert.ok(during.includes(SETTING_UP), `Nach dem Fehler steht „${SETTING_UP}“ nicht mehr da (gesehen: ${during.join(" | ")})`);
        assert.ok(!during.includes(TRY_AGAIN), "Ein kurzer Fehler beim Nachladen zeigt die Fehleransicht");

        answerStateWith(account);
        await tab.until("Die Nummer erscheint nach dem Fehler von selbst", textIsShown(NUMBER_SHOWN));
      });
    });
  }

  test("Im verborgenen Tab fragt die Seite nicht nach der Nummer. Kommt der Kunde zurück, fragt sie sofort", async () => {
    await withTab({ reply: provisioning, beforeScripts: [TAB_AND_CLOCK] }, async (tab) => {
      await openUntil(tab, `„${SETTING_UP}“ steht da`, textIsShown(SETTING_UP));
      await tab.evaluate(LEAVE_TAB);
      const before = stateRequests(tab);
      await pause(LONGER_THAN_ONE_POLL_MS);
      assert.equal(stateRequests(tab), before, "Die Seite fragt den Server, obwohl der Tab verborgen ist");

      answerStateWith(account);
      const returned = Date.now();
      await tab.evaluate(RETURN_TO_TAB);
      await tab.until("Die Nummer erscheint nach der Rückkehr", textIsShown(NUMBER_SHOWN));
      const waited = Date.now() - returned;
      assert.ok(waited < AT_ONCE_MS, `Nach der Rückkehr dauerte es ${waited} ms bis zur Nummer, sie wurde also nicht sofort geholt`);
    });
  });
}

function numberStateTests() {
  for (const [name, numberStatus, sentence] of [
    ["ist gescheitert", "failed", FAILED],
    ["ist noch nicht zugeteilt", "none", NONE],
  ]) {
    test(`Die Nummer ${name}: Die Seite sagt es und nennt den Kontakt als nächsten Schritt`, async () => {
      await withTab({ size: PHONE, reply: having({ numberStatus }) }, async (tab) => {
        const seen = await openUntil(tab, `„${sentence}“ steht in der Karte`, cardSays(sentence));
        assert.ok(await tab.evaluate(CONTACT_IN_CARD), `Bei der Nummer fehlt ein Verweis auf ${HELP_TARGET}`);
        assert.deepEqual(copyButtons(seen), [], "Ohne Nummer gibt es nichts zu kopieren");
        assert.ok(!allTexts(seen).includes(ANSWERS), `Ohne Nummer steht „${ANSWERS}“ da`);
      });
    });
  }

  for (const [name, options, sentence] of [
    ["eine Zahlung offen ist", { zustand: "zahlung_offen" }, PAYMENT_DUE],
    ["die Gesprächszeit aufgebraucht ist", { remainingMinutes: 0 }, TIME_USED_UP],
  ]) {
    for (const size of [PHONE, DESKTOP]) {
      test(`${size.width} px: Geht niemand ran, weil ${name}, steht das in der Karte bei der Nummer`, async () => {
        await withTab({ size, reply: having(options) }, async (tab) => {
          const seen = await openUntil(tab, `„${sentence}“ steht in der Karte`, cardSays(sentence));
          assert.ok(seen.card.includes(NUMBER_SHOWN), "Die Nummer fehlt in der Karte");
          assert.ok(!allTexts(seen).includes(ANSWERS), `Zugleich steht „${ANSWERS}“ da`);
        });
      });
    }
  }

  for (const [name, numberStatus, sentence] of [["wird eingerichtet", "provisioning", SETTING_UP], ["ist noch nicht zugeteilt", "none", NONE]]) {
    test(`Eine Zahlung ist offen und die Nummer ${name}: Die Karte nennt auch die offene Zahlung und bietet „Klären“ an`, async () => {
      await withTab({ reply: having({ zustand: "zahlung_offen", numberStatus }) }, async (tab) => {
        const seen = await openUntil(tab, `„${sentence}“ steht in der Karte`, cardSays(sentence));
        assert.match(seen.card, /Zahlung offen/);
        assert.ok(seen.cardButtons.some(({ text }) => text === "Klären"), "„Klären“ fehlt in der Karte");
        assert.ok(!allTexts(seen).includes(ANSWERS), `Zugleich steht „${ANSWERS}“ da`);
      });
    });
  }

  for (const [name, options] of [
    ["Laufendes Abo ohne bekannte Gesprächszeit", { remainingMinutes: null }],
    ["Nummer ohne Abo", { zustand: "ohne_abo" }],
  ]) {
    test(`${name}: Die Seite behauptet weder, dass Hermes rangeht, noch, dass niemand rangeht`, async () => {
      await withTab({ reply: having(options) }, async (tab) => {
        const seen = await openUntil(tab, "Die Nummer steht da", textIsShown(NUMBER_SHOWN));
        for (const claim of [ANSWERS, NOBODY_ANSWERS]) assert.ok(!allTexts(seen).includes(claim), `„${claim}“ steht da, obwohl die Seite es nicht weiß`);
      });
    });
  }
}

function languageTests() {
  test("Nach dem Sprachwechsel steht auch der Satz des Servers sofort in der neuen Sprache", async () => {
    await withTab({ reply: failed }, async (tab) => {
      const german = await openUntil(tab, `„${FAILED}“ steht da`, textIsShown(FAILED));
      const switched = Date.now();
      assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
      await tab.until("Der Satz des Servers steht auf Englisch da", textIsShown("We couldn't set up your number."));
      const waited = Date.now() - switched;
      assert.ok(waited < AT_ONCE_MS, `Der Satz des Servers wechselte erst nach ${waited} ms die Sprache`);
      await tab.settle();
      assertTranslated(await lookWhen(tab, "Der englische Satz steht noch da", textIsShown("We couldn't set up your number.")), german);
    });
  });

  test("Schaltet der Kunde schnell hin und zurück, überschreibt die verspätete englische Antwort die deutsche nicht", async () => {
    await withTab({ reply: failed }, async (tab) => {
      await openUntil(tab, `„${FAILED}“ steht da`, textIsShown(FAILED));
      const late = Promise.withResolvers();
      answerStateWith(({ language }) => (language === "en" ? late.promise : failed({ language })));
      try {
        await untilNextStateRequest(tab, () => tab.evaluate(clickLanguage("EN")));
        await untilNextStateRequest(tab, () => tab.evaluate(clickLanguage("DE")));
      } finally {
        late.resolve(failed({ language: "en" }));
      }
      await pause(SHORT_WAIT_MS);
      assert.ok(await tab.evaluate(textIsShown(FAILED)), "Auf der deutschen Seite steht der Satz des Servers nicht mehr auf Deutsch");
    });
  });
}

function sessionTests() {
  for (const [name, comeBack] of [
    ["in den Tab", comeBackAfterAMinute],
    ["mit „Zurück“ aus dem Zwischenspeicher des Browsers", async (tab) => {
      await tab.evaluate(`__spaeter(${ONE_MINUTE_MS})`);
      await tab.evaluate(RESTORED_FROM_CACHE);
    }],
  ]) {
    test(`Ist die Anmeldung bei der Rückkehr ${name} abgelaufen, sagt die Seite das, führt zur Anmeldung und zeigt keine Kundendaten mehr`, async () => {
      await withTab({ size: PHONE, beforeScripts: [TAB_AND_CLOCK] }, async (tab) => {
        await openUntil(tab, "Die Nummer steht da", textIsShown(NUMBER_SHOWN));
        answerStateWith(signedOut);
        await comeBack(tab);
        const seen = await lookWhen(tab, `„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
        assert.ok(seen.links.some(({ href }) => href === LOGIN_TARGET), `Kein Verweis auf ${LOGIN_TARGET}`);
        assert.equal(await tab.evaluate(buttonIsUsable(SIGN_OUT)), false, `„${SIGN_OUT}“ steht noch da, obwohl niemand angemeldet ist`);
        assertNoCustomerData(seen);
        assertFooterShown(seen);
        await pause(SHORT_WAIT_MS);
        assertNotSentToLogin(tab, "der Kunde die Seite offen hatte und selbst entscheiden soll");
      });
    });
  }

  test("Ist die Anmeldung abgelaufen, bleiben Abo, Gesprächszeit und Anrufe auch nicht unsichtbar im Dokument stehen", async () => {
    await withTab({ beforeScripts: [TAB_AND_CLOCK], reply: having({ calls: [CALL] }) }, async (tab) => {
      const customerData = ["61 %", "14. Januar", CALL.recipientName, EMAIL, NUMBER_SHOWN];
      const inDocument = async () => oneLine(await tab.evaluate(TEXT_IN_DOCUMENT_EVEN_HIDDEN));
      await openUntil(tab, "Die Nummer steht da", textIsShown(NUMBER_SHOWN));
      const before = await inDocument();
      assert.deepEqual(customerData.filter((text) => !before.includes(text)), [], "Diese Angaben fehlen schon vor dem Ablaufen");
      assert.equal(await tab.evaluate(PLAN_IN_DOCUMENT_EVEN_HIDDEN), "Pro", "Der Tarif steht schon vor dem Ablaufen nicht richtig da");

      answerStateWith(signedOut);
      await comeBackAfterAMinute(tab);
      await lookWhen(tab, `„${EXPIRED}“ steht da`, textIsShown(EXPIRED));
      const left = await inDocument();
      assert.deepEqual(customerData.filter((text) => left.includes(text)), [], "Diese Angaben des Kunden stehen ohne Anmeldung noch im Dokument");
      assert.equal(await tab.evaluate(PLAN_IN_DOCUMENT_EVEN_HIDDEN), "", "Der Tarif des Kunden steht ohne Anmeldung noch im Dokument");
    });
  });

  test("Läuft die Anmeldung ab, während die Seite auf die Nummer wartet, sagt sie auch das", async () => {
    await withTab({ reply: provisioning }, async (tab) => {
      await openUntil(tab, `„${SETTING_UP}“ steht da`, textIsShown(SETTING_UP));
      answerStateWith(signedOut);
      assertNoCustomerData(await lookWhen(tab, `„${EXPIRED}“ steht da`, textIsShown(EXPIRED)));
    });
  });

  for (const [name, broken] of [["ohne Netz", noConnection], ["bei einem Serverfehler", serverError]]) {
    test(`Rückkehr in den Tab ${name}: Nummer und E-Mail bleiben stehen, denn das ist kein Abmelden`, async () => {
      await withTab({ beforeScripts: [TAB_AND_CLOCK] }, async (tab) => {
        const before = await openUntil(tab, "Die Nummer steht da", textIsShown(NUMBER_SHOWN));
        answerStateWith(broken);
        await untilNextStateRequest(tab, () => comeBackAfterAMinute(tab));
        const seen = await lookWhen(tab, "Die Nummer steht noch da", textIsShown(NUMBER_SHOWN));
        assert.deepEqual(seen.texts, before.texts);
      });
    });
  }

  test("Wer oft zwischen Tabs wechselt, löst nicht bei jedem Wechsel eine Anfrage aus", async () => {
    await withTab({ beforeScripts: [TAB_AND_CLOCK] }, async (tab) => {
      await openUntil(tab, "Die Nummer steht da", textIsShown(NUMBER_SHOWN));
      await untilNextStateRequest(tab, () => comeBackAfterAMinute(tab));
      const before = stateRequests(tab);
      for (const step of [LEAVE_TAB, RETURN_TO_TAB, LEAVE_TAB, RETURN_TO_TAB]) await tab.evaluate(step);
      await pause(SHORT_WAIT_MS);
      assert.equal(stateRequests(tab), before, "Innerhalb von 30 s wurde noch einmal nachgeprüft");
    });
  });
}

function failureTests() {
  for (const [name, broken] of [["Der Server antwortet mit 500", serverError], ["Es gibt kein Netz", noConnection]]) {
    test(`${name} beim Öffnen: Die Seite sagt es, und „${TRY_AGAIN}“ lädt den Bereich, sobald der Server antwortet`, async () => {
      await withTab({ size: PHONE, reply: broken }, async (tab) => {
        const seen = await openUntil(tab, `Ein Knopf „${TRY_AGAIN}“ ist da`, buttonIsUsable(TRY_AGAIN));
        const sentences = (await tab.evaluate(TEXTS_OUTSIDE_FOOTER)).filter((text) => text.length >= SHORTEST_SENTENCE && text !== TRY_AGAIN);
        assert.ok(sentences.length > 0, "Zum Knopf fehlt ein Satz, was los ist");
        assertNoCustomerData(seen);
        assertFooterShown(seen);
        assertNotSentToLogin(tab, "der Kunde angemeldet sein kann");

        await untilNextStateRequest(tab, () => tab.evaluate(clickButton(TRY_AGAIN)));
        await tab.until("Nach einem weiteren Fehler lässt sich der Knopf wieder drücken", buttonIsUsable(TRY_AGAIN));

        answerStateWith(account);
        assert.ok(await tab.evaluate(clickButton(TRY_AGAIN)));
        await tab.until("Die Nummer erscheint", textIsShown(NUMBER_SHOWN));
        assert.equal(await tab.evaluate(buttonIsUsable(TRY_AGAIN)), false, `„${TRY_AGAIN}“ steht noch neben dem geladenen Bereich`);
      });
    });
  }

  test(`Ergibt „${TRY_AGAIN}“ nach einem Serverfehler, dass niemand angemeldet ist, geht es direkt zur Anmeldung`, async () => {
    await withTab({ reply: serverError }, async (tab) => {
      await tab.open(SIGNED_OUT_PATH);
      await openUntil(tab, `Ein Knopf „${TRY_AGAIN}“ ist da`, buttonIsUsable(TRY_AGAIN));
      answerStateWith(signedOut);
      await tab.evaluate(clickButton(TRY_AGAIN));
      await tab.until(`Der Browser steht auf ${LOGIN_TARGET}`, BROWSER_IS_AT_LOGIN);
      const [, ...visited] = await tab.visited();
      assert.deepEqual(visited, [`${siteOrigin()}${SIGNED_OUT_PATH}`, LOGIN_TARGET], "„Zurück“ führt nicht auf die Seite vor dem Kundenbereich");
    });
  });
}

function signOutTests() {
  async function openSignedIn(tab) {
    await openUntil(tab, `Nummer und „${SIGN_OUT}“ stehen da`, `${textIsShown(NUMBER_SHOWN)} && ${buttonIsUsable(SIGN_OUT)}`);
  }

  test("Abmelden meldet beim Server ab und geht zur Abmeldung des Anbieters", async () => {
    await withTab({}, async (tab) => {
      const target = `${siteOrigin()}${SIGNED_OUT_PATH}`;
      answerLogoutWith(() => {
        answerStateWith(signedOut);
        return loggedOutVia(target);
      });
      await openSignedIn(tab);
      await tab.evaluate(clickButton(SIGN_OUT));
      await tab.until(`Der Browser steht auf ${target}`, `location.href === ${JSON.stringify(target)}`);
      assert.equal(logoutCount(), 1);
      assertNotSentToLogin(tab, "der Anbieter ihn noch abmelden muss");
    });
  });

  test("Abmelden ohne Adresse des Anbieters: Es geht zur Anmeldung, und bis sie da ist, stehen weder Kundendaten noch „abgelaufen“ da", async () => {
    await withTab({ size: PHONE, beforeScripts: [REMEMBER_LAST_VIEW] }, async (tab) => {
      answerLogoutWith(() => {
        answerStateWith(signedOut);
        return loggedOut();
      });
      await openSignedIn(tab);
      await tab.evaluate(clickButton(SIGN_OUT));
      await tab.until(`Der Browser steht auf ${LOGIN_TARGET}`, BROWSER_IS_AT_LOGIN);
      assert.equal(logoutCount(), 1);

      await tab.open(SIGNED_OUT_PATH);
      const lastView = JSON.parse(await tab.evaluate(`sessionStorage.getItem("${LAST_VIEW}")`));
      assertNoCustomerData(lastView);
      assert.ok(!allTexts(lastView).includes(EXPIRED), `Nach dem Abmelden steht „${EXPIRED}“ da`);
    });
  });

  for (const [name, broken] of [["Der Server lehnt ab", serverError], ["Es gibt kein Netz", noConnection]]) {
    test(`Scheitert das Abmelden (${name}), sagt die Seite das, zeigt den Bereich weiter, und ein zweiter Versuch geht`, async () => {
      await withTab({ size: PHONE }, async (tab) => {
        answerLogoutWith(broken);
        await openSignedIn(tab);
        await tab.evaluate(clickButton(SIGN_OUT));
        const saysSo = `(() => { ${IN_PAGE}; return shownTexts().some((text) => text !== "${SIGN_OUT}" && /abmeld|abgemeldet/i.test(text)); })()`;
        const seen = await lookWhen(tab, "Die Seite sagt, dass das Abmelden nicht geklappt hat", saysSo);
        assert.ok(allTexts(seen).includes(NUMBER_SHOWN), "Der Bereich ist weg, obwohl der Kunde noch angemeldet ist");
        assertNotSentToLogin(tab, "der Kunde noch angemeldet ist");

        answerLogoutWith(() => loggedOutVia(`${siteOrigin()}${SIGNED_OUT_PATH}`));
        await tab.until(`„${SIGN_OUT}“ lässt sich wieder drücken`, buttonIsUsable(SIGN_OUT));
        await tab.evaluate(clickButton(SIGN_OUT));
        await tab.until("Der zweite Versuch meldet ab", `location.pathname === "${SIGNED_OUT_PATH}"`);
      });
    });
  }
}

const VIEWS = [
  { name: "Nummer wird eingerichtet", options: { numberStatus: "provisioning" }, english: textIsShown("Your number is being set up."), german: SETTING_UP },
  { name: "Nummer gescheitert", options: { numberStatus: "failed" }, english: textIsShown("We couldn't set up your number."), german: FAILED },
  { name: "keine Nummer zugeteilt", options: { numberStatus: "none" }, english: CONTACT_IN_CARD, german: NONE },
  { name: "Zahlung offen", options: { zustand: "zahlung_offen" }, english: textIsShown(NUMBER_SHOWN), german: PAYMENT_DUE },
  { name: "Gesprächszeit aufgebraucht", options: { remainingMinutes: 0 }, english: textIsShown(NUMBER_SHOWN), german: TIME_USED_UP },
  { name: "Fehler beim Öffnen", reply: serverError, english: buttonIsUsable(TRY_AGAIN_EN), german: TRY_AGAIN },
  { name: "Anmeldung abgelaufen", expires: true, english: linkIsShown(LOGIN_TARGET), german: EXPIRED },
];

async function openView(tab, { name, expires }, ready) {
  if (!expires) return openUntil(tab, `Ansicht „${name}“ steht da`, ready);
  await openUntil(tab, "Die Nummer steht da", textIsShown(NUMBER_SHOWN));
  answerStateWith(signedOut);
  await comeBackAfterAMinute(tab);
  return lookWhen(tab, `Ansicht „${name}“ steht da`, ready);
}

function viewTests() {
  for (const view of VIEWS) {
    const beforeScripts = [TAB_AND_CLOCK];
    test(`${view.name}: DE schaltet jeden Text um`, async () => {
      await withTab({ lang: "en", beforeScripts, reply: view.reply ?? having(view.options) }, async (tab) => {
        const english = await openView(tab, view, view.english);
        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        await tab.until(`„${view.german}“ steht da`, textIsShown(view.german));
        await pause(SHORT_WAIT_MS);
        assertTranslated(await lookWhen(tab, `„${view.german}“ steht noch da`, textIsShown(view.german)), english);
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
      });
    });
  }
}

function wrongOriginTests() {
  for (const address of [`${PAGE}?quelle=mail#verbinden`, `${PAGE}/bezahlen?tarif=starter#kuendigen`, `${PAGE}/nummer?sub=pending&tarif=starter#oben`]) {
    test(`${WEBSITE}${address}: Dort gibt es keine Anmeldung, also wechselt der Browser auf dieselbe Adresse unter ${GATEWAY}`, async () => {
      await withTab({ onWebsite: true }, async (tab) => {
        await tab.cdp("Page.navigate", { url: `${WEBSITE}${address}` });
        await tab.until(`Der Browser steht auf ${GATEWAY}${address}`, `location.href === ${JSON.stringify(`${GATEWAY}${address}`)}`);
      });
    });
  }
}

describe("Neuer Kundenbereich: Abstand beim Nachladen der Nummer", pollDelayTests);

describe("Neuer Kundenbereich /app: Nummer ohne Neuladen, übrige Zustände, Fehler, Abmelden", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-zustaende-"));
  after(stopAccountSite);

  arrivalTests();
  numberStateTests();
  languageTests();
  sessionTests();
  failureTests();
  signOutTests();
  viewTests();
  wrongOriginTests();
});
