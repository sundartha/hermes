import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { CLIPBOARD_ALLOWED, CLIPBOARD_MISSING, CLIPBOARD_REFUSED, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";
import {
  ANSWERS, BROWSER_IS_AT_LOGIN, CARD_TEXT, COUNTRY_LABEL, DESKTOP, EMAIL, HELP_TARGET, IN_PAGE, LOGIN_TARGET, NUMBER, NUMBER_SHOWN, PAGE,
  PAYMENT_PATH, PHONE, SKIP, TAB_AND_CLOCK, account, answerLoginWith, answerStateWith, assertTranslated, backToAccountAfterLogin, cardSays, clickLanguage,
  comeBackAfterAMinute, countryIsShown, linkIsShown, lookWhen, notActivated, openPage, openWithNumber,
  signedOut, siteOrigin, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";

const PAGE_BEFORE = UNKNOWN_ADDRESS;
const CANCEL_WITHOUT_LOGIN = "/kuendigen";
const CANCEL_IN_ACCOUNT = `${PAGE}#kuendigen`;
const HALF = 0.5;
const READING_TIME_MS = 3000;
const COPIED = "Kopiert";

const FOOTER = {
  de: {
    help: "Hilfe",
    legal: { AGB: "/agb", Datenschutz: "/datenschutz", Impressum: "/impressum" },
    cancel: "Verträge hier kündigen",
    withdraw: "Vertrag widerrufen",
  },
  en: {
    help: "Help",
    legal: { Terms: "/legal/terms", Privacy: "/legal/privacy", Imprint: "/legal/imprint" },
    cancel: "Cancel contracts here",
    withdraw: "Withdraw from contract",
  },
};

const AREA_SEEN = "bereichGesehen";
const WATCH_FOR_ACCOUNT_AREA = `if (location.pathname.startsWith("${PAGE}")) {
  ${IN_PAGE}
  const look = () => {
    if (document.body && isAccountAreaShown()) sessionStorage.setItem("${AREA_SEEN}", "ja");
  };
  const lookEveryFrame = () => {
    look();
    requestAnimationFrame(lookEveryFrame);
  };
  requestAnimationFrame(lookEveryFrame);
  addEventListener("pagehide", look);
}`;

const CLICK_COPY = `(() => {
  const button = [...document.querySelectorAll("aside button")].find((candidate) => candidate.checkVisibility() && /kopieren/i.test(candidate.innerText));
  button?.click();
  return Boolean(button);
})()`;

const MARKED_HINT_SHOWN = `(() => { ${IN_PAGE}; return /markiert/i.test(shownTexts().join(" ")); })()`;

function linkNamed(links, label) {
  return links.find((link) => link.text.toLowerCase() === label.toLowerCase());
}

function assertFooterLink(seen, label, href) {
  const link = linkNamed(seen.footerLinks, label);
  assert.ok(link, `Fuß: kein sichtbarer Verweis „${label}“ (gesehen: ${seen.footerLinks.map((one) => one.text).join(" | ")})`);
  assert.equal(link.href, href, `Fuß: „${label}“ führt auf ${link.href} statt auf ${href}`);
  return link;
}

function onSameLine(one, other) {
  const middleIn = ({ top, bottom }, inner) => inner.top + inner.height * HALF > top && inner.top + inner.height * HALF < bottom;
  return middleIn(one, other) || middleIn(other, one);
}

function assertFooter(seen, { origin, lang, cancelTarget }) {
  const words = FOOTER[lang];
  const ordinary = [
    assertFooterLink(seen, words.help, HELP_TARGET),
    ...Object.entries(words.legal).map(([label, path]) => assertFooterLink(seen, label, `${origin}${path}`)),
  ];
  const legalRights = [
    assertFooterLink(seen, words.cancel, `${origin}${cancelTarget}`),
    assertFooterLink(seen, words.withdraw, `${origin}/widerruf`),
  ];
  for (const right of legalRights) {
    const neighbour = ordinary.find((link) => onSameLine(link, right));
    assert.equal(neighbour, undefined, `Fuß: „${right.text}“ steht in einer Zeile mit „${neighbour?.text}“ statt für sich`);
  }
  for (const label of ["DE", "EN"]) assert.ok(linkNamed(seen.buttons, label), `Fuß: kein Knopf „${label}“`);
}

function numberTests() {
  for (const [name, size] of [["390 px", PHONE], ["1280 px", DESKTOP]]) {
    test(`${name}: Ein Kunde mit Abo sieht in der Karte die „Nummer von Hermes“`, async () => {
      await withTab({ size }, async (tab) => {
        const seen = await openWithNumber(tab);
        for (const text of ["Nummer von Hermes", NUMBER_SHOWN]) assert.ok(seen.card.includes(text), `„${text}“ fehlt in der Karte (dort steht: ${seen.card})`);
        assert.equal(seen.path, PAGE);
      });
    });
  }

  test("1280 px: Ein Kunde mit Abo sieht seine E-Mail", async () => {
    await withTab({ size: DESKTOP }, async (tab) => {
      const { texts } = await openWithNumber(tab);
      assert.ok(texts.includes(EMAIL), `Die E-Mail des Kontos fehlt (gesehen: ${texts.join(" | ")})`);
    });
  });

  test("Bei der Nummer eines laufenden Abos steht, dass Hermes rangeht", async () => {
    await withTab({}, async (tab) => {
      await openWithNumber(tab);
      await tab.until(`„${ANSWERS}“ steht in der Karte`, cardSays(ANSWERS));
    });
  });

  test("Ein Konto ohne E-Mail zeigt an ihrer Stelle nichts, auch keinen Beispielwert", async () => {
    await withTab({ reply: () => account({ accountEmail: null }) }, async (tab) => {
      const { texts } = await openWithNumber(tab);
      assert.deepEqual(texts.filter((text) => /@|\bnull\b|undefined/.test(text)), []);
    });
  });
}

function countryTests() {
  for (const [country, german, english] of [["US", "USA", "US"], ["CA", "Kanada", "Canada"]]) {
    test(`Bei der Nummer steht ihr Land: „${german}“, nach dem Umschalten auf Englisch „${english}“`, async () => {
      await withTab({ reply: ({ language }) => account({ language, numberCountry: country }) }, async (tab) => {
        await openWithNumber(tab);
        await tab.until(`Bei der Nummer steht als Land „${german}“`, countryIsShown("de", country));

        assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
        await tab.until(`Bei der Nummer steht als Land „${english}“`, countryIsShown("en", country));
        await tab.settle();
        assert.doesNotMatch(await tab.evaluate(CARD_TEXT), new RegExp(`\\bLand\\b|\\b(USA|Kanada)\\b`), "Auf der englischen Seite steht das Land noch auf Deutsch");
      });
    });
  }

  test("Ist das Land der Nummer nicht bekannt, steht dazu nichts da, auch keine leere Zeile und kein Rest des vorigen Landes", async () => {
    const unknown = ({ language }) => account({ language, numberCountry: null });
    const assertNothingAboutCountry = async (tab) => {
      const text = await tab.evaluate(CARD_TEXT);
      for (const wrong of [COUNTRY_LABEL, /\bUSA?\b/, /\bnull\b|undefined/]) assert.doesNotMatch(text, wrong);
    };
    await withTab({ reply: unknown, beforeScripts: [TAB_AND_CLOCK] }, async (tab) => {
      await openWithNumber(tab);
      await assertNothingAboutCountry(tab);

      answerStateWith(account);
      await comeBackAfterAMinute(tab);
      await tab.until("Sobald der Server das Land nennt, steht es da", countryIsShown("de", "US"));

      answerStateWith(unknown);
      await comeBackAfterAMinute(tab);
      await tab.until("Nennt der Server kein Land mehr, ist die Zeile weg", `!${countryIsShown("de", "US")}`);
      await assertNothingAboutCountry(tab);
    });
  });
}

function copyTests() {
  for (const [name, clipboard] of [["", CLIPBOARD_ALLOWED], [", auch in einem Browser ohne navigator.clipboard", CLIPBOARD_MISSING]]) {
    test(`Kopieren legt die Nummer ohne Leerzeichen in die Zwischenablage und sagt „Kopiert“${name}`, async () => {
      await withTab({ beforeScripts: [clipboard] }, async (tab) => {
        await openWithNumber(tab);
        assert.ok(await tab.evaluate(CLICK_COPY), "Bei der Nummer ist kein Knopf „Kopieren“ zu sehen");
        await tab.until("Die Seite sagt „Kopiert“", textIsShown(COPIED));
        assert.deepEqual(await tab.evaluate("window.__kopiert"), [NUMBER]);
      });
    });
  }

  test("Verweigert der Browser das Kopieren, ist die Nummer markiert, und die Seite sagt das statt „Kopiert“", async () => {
    await withTab({ beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await openWithNumber(tab);
      assert.ok(await tab.evaluate(CLICK_COPY), "Bei der Nummer ist kein Knopf „Kopieren“ zu sehen");
      const seen = await lookWhen(tab, "Die Seite sagt, dass die Nummer markiert ist", MARKED_HINT_SHOWN);
      assert.ok(!seen.texts.join(" ").includes(COPIED), "Die Seite sagt „Kopiert“, obwohl nichts kopiert wurde");
      assert.equal((await tab.evaluate("String(getSelection())")).replace(/\s/g, ""), NUMBER, "Die Nummer ist nicht markiert");
    });
  });

  test("Muss der Kunde die Nummer selbst kopieren, bleibt der Hinweis darauf stehen, statt nach einem Moment zu verschwinden", { timeout: ZEITGRENZE_MS }, async () => {
    await withTab({ testuhr: true, beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await openWithNumber(tab);
      assert.ok(await tab.evaluate(CLICK_COPY), "Bei der Nummer ist kein Knopf „Kopieren“ zu sehen");
      await tab.until("Die Seite sagt, dass die Nummer markiert ist", MARKED_HINT_SHOWN);
      await uhrVorstellen(tab, READING_TIME_MS);
      assert.ok(await tab.evaluate(MARKED_HINT_SHOWN), "Der Hinweis „markiert“ ist verschwunden, bevor der Kunde kopieren konnte");
    });
  });
}

async function openAfterAnotherPage(tab, reply) {
  const state = Promise.withResolvers();
  answerStateWith(() => state.promise);
  try {
    await tab.open(PAGE_BEFORE);
    await openPage(tab);
  } finally {
    answerStateWith(reply);
    state.resolve(reply());
  }
}

function redirectTests() {
  for (const [name, reply] of [
    ["Konto nicht freigeschaltet (403)", notActivated],
    ["Abo beendet, keine Nummer", () => account({ zustand: "beendet", numberStatus: "none" })],
    ["nie gebucht, keine Nummer", () => account({ zustand: "ohne_abo", numberStatus: "none" })],
  ]) {
    test(`${name}: Der Kunde kommt zu /app/bezahlen, ohne einen leeren Bereich zu sehen, und „Zurück“ führt auf die Seite davor`, async () => {
      await withTab({ size: PHONE, beforeScripts: [WATCH_FOR_ACCOUNT_AREA] }, async (tab) => {
        await openAfterAnotherPage(tab, reply);
        await tab.until(`Der Browser steht auf ${PAYMENT_PATH}`, `location.href === "${siteOrigin()}${PAYMENT_PATH}" && document.readyState === "complete"`);
        assert.equal(await tab.evaluate(`sessionStorage.getItem("${AREA_SEEN}")`), null, "Vor der Weiterleitung war ein leerer Kundenbereich zu sehen");
        const [, ...visited] = await tab.visited();
        assert.deepEqual(visited, [`${siteOrigin()}${PAGE_BEFORE}`, `${siteOrigin()}${PAYMENT_PATH}`], "„Zurück“ führt nicht auf die Seite vor dem Kundenbereich");
      });
    });
  }
}

function accessTests() {
  test("Wer ohne Abo eine Nummer hat, bleibt in seinem Bereich, und die Seite verspricht nicht, dass Hermes rangeht", async () => {
    await withTab({ reply: () => account({ zustand: "ohne_abo" }) }, async (tab) => {
      const seen = await openWithNumber(tab);
      assert.ok(!seen.texts.join(" ").includes(ANSWERS), `Ohne Abo steht „${ANSWERS}“ da`);
      assert.equal(seen.path, PAGE);
      assert.deepEqual(tab.requests.filter((url) => new URL(url).pathname === PAYMENT_PATH), [], "Der Browser wurde zum Bezahlen geschickt");
    });
  });

  test("Wer ohne Anmeldung /app öffnet, kommt direkt zur Anmeldung, ohne einen leeren Bereich zu sehen, und „Zurück“ führt auf die Seite davor", async () => {
    await withTab({ size: PHONE, beforeScripts: [WATCH_FOR_ACCOUNT_AREA] }, async (tab) => {
      await openAfterAnotherPage(tab, signedOut);
      await tab.until(`Der Browser steht auf ${LOGIN_TARGET}`, BROWSER_IS_AT_LOGIN);
      const [, ...visited] = await tab.visited();
      assert.deepEqual(visited, [`${siteOrigin()}${PAGE_BEFORE}`, LOGIN_TARGET], "„Zurück“ führt nicht auf die Seite vor dem Kundenbereich");

      await tab.back(PAGE_BEFORE);
      assert.equal(await tab.evaluate(`sessionStorage.getItem("${AREA_SEEN}")`), null, "Vor der Anmeldung war ein leerer Kundenbereich zu sehen");
    });
  });

  test("Kommt der Kunde nach der Anmeldung zurück auf /app, steht sein Kundenbereich da", async () => {
    await withTab({}, async (tab) => {
      answerLoginWith(() => {
        answerStateWith(account);
        return backToAccountAfterLogin();
      });
      await openAfterAnotherPage(tab, signedOut);
      const seen = await lookWhen(tab, "Nach der Anmeldung steht die Nummer in der Karte", cardSays(NUMBER_SHOWN));
      assert.equal(seen.path, PAGE);
      assert.ok(seen.texts.includes(EMAIL), `Die E-Mail des Kontos fehlt (gesehen: ${seen.texts.join(" | ")})`);
    });
  });
}

function footerTests() {
  for (const { name, reply, expires, ready, cancelTarget } of [
    { name: "Anmeldung abgelaufen", reply: account, expires: true, ready: linkIsShown(LOGIN_TARGET), cancelTarget: CANCEL_WITHOUT_LOGIN },
    { name: "Nummer ohne Abo", reply: () => account({ zustand: "ohne_abo" }), ready: textIsShown(NUMBER_SHOWN), cancelTarget: CANCEL_WITHOUT_LOGIN },
    { name: "laufendes Abo", reply: account, ready: textIsShown(NUMBER_SHOWN), cancelTarget: CANCEL_IN_ACCOUNT },
    { name: "Zahlung offen", reply: () => account({ zustand: "zahlung_offen" }), ready: textIsShown(NUMBER_SHOWN), cancelTarget: CANCEL_IN_ACCOUNT },
  ]) {
    for (const [lang, size] of [["de", PHONE], ["en", DESKTOP]]) {
      test(`Fuß (${name}, ${lang}, ${size.width} px): alle Verweise stimmen, Kündigen führt auf ${cancelTarget} und steht wie Widerrufen für sich`, async () => {
        await withTab({ lang, size, reply, beforeScripts: [TAB_AND_CLOCK] }, async (tab) => {
          await openWithNumber(tab);
          if (expires) {
            answerStateWith(signedOut);
            await comeBackAfterAMinute(tab);
          }
          assertFooter(await lookWhen(tab, `Ansicht „${name}“ steht da`, ready), { origin: siteOrigin(), lang, cancelTarget });
        });
      });
    }
  }
}

function viewTests() {
  const ready = textIsShown(NUMBER_SHOWN);

  test("DE/EN schaltet alle Texte um, und die Wahl gilt nach dem Neuladen", async () => {
    await withTab({ lang: "en" }, async (tab) => {
      const english = await openWithNumber(tab);
      assert.equal(english.lang, "en", "Ein englischer Browser bekommt die Seite nicht auf Englisch");

      assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
      const german = await lookWhen(tab, "Nach dem Umschalten steht die Nummer noch da", ready);
      assert.equal(german.lang, "de");
      assertTranslated(german, english);

      await tab.reload();
      const reloaded = await lookWhen(tab, "Nach dem Neuladen steht die Nummer wieder da", ready);
      assert.equal(reloaded.lang, "de", "Nach dem Neuladen gilt die gewählte Sprache nicht mehr");
      assertTranslated(reloaded, english);

      assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
      const back = await lookWhen(tab, "Nach dem Zurückschalten steht die Nummer noch da", ready);
      assertTranslated(back, german);
    });
  });

  test("Keine Suchmaschine, kein Verstoß gegen die Sicherheitsregeln des Gateways, keine fremde Anfrage", async () => {
    await withTab({}, async (tab) => {
      const seen = await openWithNumber(tab);
      assert.equal(seen.robots, "noindex", "Die Seite trägt kein noindex");
      assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
      assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
    });
  });
}

describe("Neuer Kundenbereich /app: Nummer, Weiterleitung ohne Abo, Anmelden, Fuß", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  numberTests();
  countryTests();
  copyTests();
  redirectTests();
  accessTests();
  footerTests();
  viewTests();
});
