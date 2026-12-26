import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { CLIPBOARD_ALLOWED, CLIPBOARD_MISSING, CLIPBOARD_REFUSED, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";
import {
  ANSWERS, COUNTRY_LABEL, DESKTOP, EMAIL, HELP_TARGET, IN_PAGE, LOGIN_TARGET, LONG_EMAIL, NUMBER, NUMBER_SHOWN, PAGE, PAYMENT_PATH, PHONE, SIGN_IN, SKIP,
  SMALLEST_TOUCH_HEIGHT, SMALL_PHONE, TAB_AND_CLOCK, TEXT_BESIDE_NUMBER, account, answerStateWith, assertTranslated, clickLanguage,
  comeBackAfterAMinute, countryIsShown, linkIsShown, lookWhen, notActivated, openPage, openWithNumber,
  signedOut, siteOrigin, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const PAGE_BEFORE = UNKNOWN_ADDRESS;
const CANCEL_WITHOUT_LOGIN = "/kuendigen";
const CANCEL_IN_ACCOUNT = `${PAYMENT_PATH}#kuendigen`;
const HALF = 0.5;
const READING_TIME_MS = 3000;
const COPIED = "Kopiert";

const FOOTER = {
  de: {
    help: "Hilfe",
    invoices: "Rechnungen",
    legal: { AGB: "/agb", Datenschutz: "/datenschutz", Impressum: "/impressum" },
    cancel: "Verträge hier kündigen",
    withdraw: "Vertrag widerrufen",
  },
  en: {
    help: "Help",
    invoices: "Invoices",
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
  const button = [...document.querySelectorAll("button")].find((candidate) => candidate.checkVisibility() && /kopieren/i.test(candidate.innerText));
  button?.click();
  return Boolean(button);
})()`;

const MARKED_HINT_SHOWN = `(() => { ${IN_PAGE}; return /markiert/i.test(shownTexts().join(" ")); })()`;

const VIEWS = [
  { name: "angemeldet mit Nummer", reply: account, ready: textIsShown(NUMBER_SHOWN) },
  { name: "nicht angemeldet", reply: signedOut, ready: linkIsShown(LOGIN_TARGET) },
];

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
    assertFooterLink(seen, words.invoices, `${origin}${PAYMENT_PATH}`),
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
    test(`${name}: Ein Kunde mit Abo sieht oben seine Nummer und seine E-Mail`, async () => {
      await withTab({ size }, async (tab) => {
        const seen = await openWithNumber(tab);
        assert.ok(seen.number.top >= 0 && seen.number.bottom <= seen.viewport.height, "Die Nummer ist ohne Scrollen nicht zu sehen");
        assert.ok(seen.texts.includes(EMAIL), `Die E-Mail des Kontos fehlt (gesehen: ${seen.texts.join(" | ")})`);
        assert.ok(seen.area, "Bei der Nummer fehlen Überschrift und Kopierknopf");
        assert.equal(seen.path, PAGE);
      });
    });
  }

  test("Unter der Nummer eines laufenden Abos steht, dass Hermes rangeht", async () => {
    await withTab({}, async (tab) => {
      await openWithNumber(tab);
      const seen = await lookWhen(tab, `„${ANSWERS}“ steht da`, textIsShown(ANSWERS));
      const sentence = await tab.evaluate(`(() => { ${IN_PAGE}; return boxOfText(${JSON.stringify(ANSWERS)}); })()`);
      assert.ok(sentence.top >= seen.number.top, "Der Satz steht über der Nummer statt darunter");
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
        assert.doesNotMatch(await tab.evaluate(TEXT_BESIDE_NUMBER), new RegExp(`\\bLand\\b|\\b(USA|Kanada)\\b`), "Auf der englischen Seite steht das Land noch auf Deutsch");
      });
    });
  }

  test("Ist das Land der Nummer nicht bekannt, steht dazu nichts da, auch keine leere Zeile und kein Rest des vorigen Landes", async () => {
    const unknown = ({ language }) => account({ language, numberCountry: null });
    const assertNothingAboutCountry = async (tab) => {
      const text = await tab.evaluate(TEXT_BESIDE_NUMBER);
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

  test("Muss der Kunde die Nummer selbst kopieren, bleibt der Hinweis darauf stehen, statt nach einem Moment zu verschwinden", async () => {
    await withTab({ beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await openWithNumber(tab);
      assert.ok(await tab.evaluate(CLICK_COPY), "Bei der Nummer ist kein Knopf „Kopieren“ zu sehen");
      await tab.until("Die Seite sagt, dass die Nummer markiert ist", MARKED_HINT_SHOWN);
      await new Promise((resolve) => setTimeout(resolve, READING_TIME_MS));
      assert.ok(await tab.evaluate(MARKED_HINT_SHOWN), "Der Hinweis „markiert“ ist verschwunden, bevor der Kunde kopieren konnte");
    });
  });
}

function redirectTests() {
  for (const [name, reply] of [
    ["Konto nicht freigeschaltet (403)", notActivated],
    ["Abo beendet, keine Nummer", () => account({ zustand: "beendet", numberStatus: "none" })],
    ["nie gebucht, keine Nummer", () => account({ zustand: "ohne_abo", numberStatus: "none" })],
  ]) {
    test(`${name}: Der Kunde kommt zu /app/bezahlen, ohne einen leeren Bereich zu sehen, und „Zurück“ führt auf die Seite davor`, async () => {
      await withTab({ size: PHONE, beforeScripts: [WATCH_FOR_ACCOUNT_AREA] }, async (tab) => {
        const state = Promise.withResolvers();
        answerStateWith(() => state.promise);
        try {
          await tab.open(PAGE_BEFORE);
          await openPage(tab);
        } finally {
          state.resolve(reply());
        }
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

  test("Wer nicht angemeldet ist, sieht „Melde dich an“ mit dem Weg zur Anmeldung und keinen Kundenbereich", async () => {
    await withTab({ reply: signedOut }, async (tab) => {
      await openPage(tab);
      const seen = await lookWhen(tab, `Ein Verweis auf ${LOGIN_TARGET} ist zu sehen`, linkIsShown(LOGIN_TARGET));
      assert.ok(seen.texts.join(" ").includes(SIGN_IN), `„${SIGN_IN}“ fehlt (gesehen: ${seen.texts.join(" | ")})`);
      assert.equal(seen.area, false, "Ohne Anmeldung ist der Kundenbereich zu sehen");
    });
  });
}

function footerTests() {
  for (const { name, reply, ready, cancelTarget } of [
    { name: "nicht angemeldet", reply: signedOut, ready: linkIsShown(LOGIN_TARGET), cancelTarget: CANCEL_WITHOUT_LOGIN },
    { name: "Nummer ohne Abo", reply: () => account({ zustand: "ohne_abo" }), ready: textIsShown(NUMBER_SHOWN), cancelTarget: CANCEL_WITHOUT_LOGIN },
    { name: "laufendes Abo", reply: account, ready: textIsShown(NUMBER_SHOWN), cancelTarget: CANCEL_IN_ACCOUNT },
    { name: "Zahlung offen", reply: () => account({ zustand: "zahlung_offen" }), ready: textIsShown(NUMBER_SHOWN), cancelTarget: CANCEL_IN_ACCOUNT },
  ]) {
    for (const [lang, size] of [["de", PHONE], ["en", DESKTOP]]) {
      test(`Fuß (${name}, ${lang}, ${size.width} px): alle Verweise stimmen, Kündigen führt auf ${cancelTarget} und steht wie Widerrufen für sich`, async () => {
        await withTab({ lang, size, reply }, async (tab) => {
          await openPage(tab);
          assertFooter(await lookWhen(tab, `Ansicht „${name}“ steht da`, ready), { origin: siteOrigin(), lang, cancelTarget });
        });
      });
    }
  }
}

function viewTests() {
  for (const { name, reply, ready } of VIEWS) {
    test(`DE/EN schaltet alle Texte um, und die Wahl gilt nach dem Neuladen (${name})`, async () => {
      await withTab({ lang: "en", reply }, async (tab) => {
        await openPage(tab);
        const english = await lookWhen(tab, `Ansicht „${name}“ steht da`, ready);
        assert.equal(english.lang, "en", "Ein englischer Browser bekommt die Seite nicht auf Englisch");

        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        const german = await lookWhen(tab, "Nach dem Umschalten steht die Ansicht noch da", ready);
        assert.equal(german.lang, "de");
        assertTranslated(german, english);

        await tab.reload();
        const reloaded = await lookWhen(tab, "Nach dem Neuladen steht die Ansicht wieder da", ready);
        assert.equal(reloaded.lang, "de", "Nach dem Neuladen gilt die gewählte Sprache nicht mehr");
        assertTranslated(reloaded, english);

        assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
        const back = await lookWhen(tab, "Nach dem Zurückschalten steht die Ansicht noch da", ready);
        assertTranslated(back, german);
      });
    });

    for (const size of [SMALL_PHONE, PHONE, DESKTOP]) {
      test(`${size.width} px (${name}): nichts ragt seitlich heraus, Knöpfe sind am Handy groß genug, keine Suchmaschine, keine fremde Anfrage`, async () => {
        const wideReply = reply === account ? () => account({ accountEmail: LONG_EMAIL }) : reply;
        await withTab({ size, reply: wideReply }, async (tab) => {
          await openPage(tab);
          const seen = await lookWhen(tab, `Ansicht „${name}“ steht da`, ready);
          assert.ok(seen.scrollWidth <= size.width, `waagrechter Überlauf: ${seen.scrollWidth} px bei ${size.width} px Breite`);
          if (seen.number) assert.ok(seen.number.left >= 0 && seen.number.right <= size.width, "Die Nummer ist seitlich abgeschnitten");
          assert.equal(seen.robots, "noindex", "Die Seite trägt kein noindex");
          assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
          assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
          if (size === DESKTOP) return;
          const pressable = [...seen.buttons, ...seen.links.filter((link) => link.href === LOGIN_TARGET)];
          const tooSmall = pressable.filter(({ height }) => Math.round(height) < SMALLEST_TOUCH_HEIGHT).map(({ text, height }) => `„${text}“ ${height} px`);
          assert.deepEqual(tooSmall, [], `Diese Knöpfe sind niedriger als ${SMALLEST_TOUCH_HEIGHT} px`);
        });
      });
    }
  }
}

describe("Neuer Kundenbereich /app: Nummer, Weiterleitung ohne Abo, Anmelden, Fuß", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-nummer-"));
  after(stopAccountSite);

  numberTests();
  countryTests();
  copyTests();
  redirectTests();
  accessTests();
  footerTests();
  viewTests();
});
