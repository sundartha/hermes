import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ACCOUNT_EXISTS,
  DESKTOP,
  EMAIL,
  ENDED_SUBSCRIPTION,
  HALF_OFF_FOR_THREE_MONTHS,
  HTTP,
  NAME,
  OTHER_ACCOUNT,
  PHONE,
  READY_TO_PAY,
  SHOWN,
  SKIP,
  SUBSCRIPTION_ENDED,
  VOUCHER,
  WITHOUT_SUBSCRIPTION,
  buy,
  buyButton,
  checkoutReady,
  clickOnControl,
  discountedSession,
  field,
  fill,
  json,
  paymentPage,
  redeemVoucher,
  shownMessage,
  shownOrder,
  typeVoucher,
  visibleControl,
} from "./bezahlseite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS } from "./kontrast.js";
import {
  LOOK_FUNCTIONS,
  MIN_SHAPE_CONTRAST,
  OUTSIDE_PX,
  assertContrast,
  assertEveryControlShowsFocus,
  contrastBetween,
  faintEdges,
  hexOf,
  pictureOf,
} from "./lesbarkeit.js";
import { assertClearOfCutout } from "./neue-seite-im-browser.js";
import { assertReadable, inPage } from "./startseite-im-browser.js";
import { APPLE_PAY_BUTTONS, applePayAtStripe, declineAtStripe, seenByStripe } from "./stripe-attrappe.js";

const CAMERA_CUTOUT_PX = 47;
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const MIN_TOUCH_PX = 44;
const MIN_FIELD_FONT_PX = 16;
const WOFF2_START = "wOF2";
const FONT = "Space Grotesk";
const MIN_CHANGED_SHARE = 0.05;
const MOST_TRIES = 100;
const INSIDE_PX = 8;
const VISIBLE_CHANGE = 1.5;
const MIN_LOCKED_SHARE = 0.1;
const MAX_NOISE_SHARE = 0.02;
const CONSENT_REQUEST = /\/checkout-bereit$/;
const LONG_EMAIL = "maximilianefriederikevonundzuhohenlohelangenburg@kundenbuchhaltungsueddeutschland.example";
const DECLINED = "Deine Karte wurde abgelehnt.";

const visit = paymentPage();

async function readFile(address) {
  const file = await fetch(address);
  return file.text();
}

function touchArea(element) {
  const HALF = 2;
  element.scrollIntoView({ block: "center", behavior: "instant" });
  const { left, top, width, height } = element.getBoundingClientRect();
  const middle = { left: left + width / HALF, top: top + height / HALF };
  const reach = (right, down) => {
    let steps = 0;
    while (element.contains(document.elementFromPoint(middle.left + right * (steps + 1), middle.top + down * (steps + 1)))) steps += 1;
    return steps;
  };
  return { width: reach(-1, 0) + 1 + reach(1, 0), height: reach(0, -1) + 1 + reach(0, 1) };
}

const OR = { de: "oder", en: "or" };

async function showApplePay(tab, lang = "de") {
  await applePayAtStripe(tab, { available: true });
  await tab.until(`Unter dem Kaufknopf steht „${OR[lang]}“`, `[...document.querySelectorAll("main *")].some((element) => element.textContent.trim() === "${OR[lang]}" && element.checkVisibility({ visibilityProperty: true }))`);
}

const inOrderPage = (call) => inPage(call, { scope: "main", functions: LOOK_FUNCTIONS });

const OPERATOR = json(HTTP.ok, { ...JSON.parse(WITHOUT_SUBSCRIPTION.body), betreiber: true });
const VIEWS = [
  { size: PHONE, lang: "de", browserLanguage: "de-DE" },
  { size: PHONE, lang: "en", browserLanguage: "en-US" },
  { size: DESKTOP, lang: "de", browserLanguage: "de-DE" },
];
const STATES = [
  {
    what: "Bestellung, alle Angaben fehlen",
    async reach(tab, lang) {
      await shownOrder(tab);
      await buy(tab, lang);
    },
  },
  {
    what: "Zur E-Mail gibt es schon ein Konto",
    given: { ready: ACCOUNT_EXISTS },
    async reach(tab, lang) {
      await shownOrder(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await buy(tab, lang);
      await tab.until("Die Meldung zum vorhandenen Konto steht da", `${SHOWN}.messages.some((message) => /schon ein Konto|already an account|already has an account/i.test(message))`);
    },
  },
  {
    what: "Bestellung mit einem Rabatt für 3 Monate",
    given: { session: discountedSession(HALF_OFF_FOR_THREE_MONTHS) },
    async reach(tab) {
      await shownOrder(tab);
      await tab.until("Neben dem Preis des ersten Monats steht der Preis danach (5,11 €)", `${SHOWN}.amounts.some(({ amount }) => amount === "5,11 €")`);
    },
  },
  {
    what: "Der Gutscheincode gilt nicht",
    async reach(tab, lang) {
      await shownOrder(tab);
      await redeemVoucher(tab, "MIDSA", lang);
      await tab.until("Die Meldung zum Gutscheincode steht da", `${SHOWN}.messages.some((message) => /gilt nicht|not valid/i.test(message))`);
    },
  },
  {
    what: "Ein Gutschein ist eingelöst",
    given: { promotionCodes: { MIDAS: discountedSession(HALF_OFF_FOR_THREE_MONTHS) } },
    async reach(tab, lang) {
      await shownOrder(tab);
      await redeemVoucher(tab, "MIDAS", lang);
      await tab.until("Neben dem eingelösten Code steht „Entfernen“", `Boolean(${visibleControl(VOUCHER[lang].remove)})`);
    },
  },
  {
    what: "Das Gerät kann Apple Pay",
    async reach(tab, lang) {
      await shownOrder(tab);
      await showApplePay(tab, lang);
    },
  },
  { what: "Ein Betreiber ohne Abo sieht den Weg zu den Kundenwünschen", given: { subscription: OPERATOR }, reach: shownOrder },
  { what: "Die Zahlung ist gescheitert", given: { search: "?sub=failed" }, reach: shownOrder },
  { what: "Der Stand des Abos lässt sich nicht laden", given: { subscription: json(HTTP.serverError, {}) } },
  { what: "Das Zahlungsfeld lädt nicht", given: { checkout: json(HTTP.unavailable, {}) } },
  { what: "Buchen ist nicht möglich", given: { checkout: json(HTTP.forbidden, {}) } },
  { what: "Das Abo ist unklar", given: { subscription: json(HTTP.conflict, { error: "subscription_unclear" }) } },
  { what: "Bezahlt, aber das Konto gibt es schon", given: { search: "?sub=account_exists" } },
  {
    what: "Angemeldet mit einer sehr langen Adresse, und das Abmelden ist gescheitert",
    given: { subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(LONG_EMAIL), logout: json(HTTP.serverError, {}) },
    views: [...VIEWS, { size: DESKTOP, lang: "en", browserLanguage: "en-US" }],
    async reach(tab, lang) {
      const { text } = await shownOrder(tab);
      assert.ok(text.includes(LONG_EMAIL), `Die Adresse des Kontos steht nicht da (gesehen: „${text}“)`);
      await clickOnControl(tab, OTHER_ACCOUNT[lang]);
      await tab.until("Die Meldung zum gescheiterten Abmelden steht da", `${SHOWN}.messages.some((message) => /Abmelden hat nicht geklappt|Signing out didn’t work/.test(message))`);
    },
  },
  {
    what: "Angemeldet, und das Abo ist beendet",
    given: { subscription: ENDED_SUBSCRIPTION, checkout: checkoutReady(EMAIL) },
    views: [...VIEWS, { size: DESKTOP, lang: "en", browserLanguage: "en-US" }],
    async reach(tab, lang) {
      const { text } = await shownOrder(tab);
      assert.ok(text.includes(SUBSCRIPTION_ENDED[lang]), `„${SUBSCRIPTION_ENDED[lang]}“ steht nicht da (gesehen: „${text}“)`);
    },
  },
];

describe("/app/bezahlen: Aufteilung auf Handy und Desktop", { skip: SKIP }, () => {
  test("Quer gehaltenes Handy mit Kamera-Aussparung: Weder Logo und „Zurück zu den Preisen“ noch die Bestellung liegen darunter", async () => {
    await visit({ size: PHONE_SIDEWAYS, cutout: CAMERA_CUTOUT_PX }, async ({ tab }) => {
      await shownOrder(tab);
      assertClearOfCutout(await tab.evaluate(inOrderPage("whatIsShown()")), { path: "/app/bezahlen", cutout: CAMERA_CUTOUT_PX });
    });
  });

  test("Auf dem Handy sind Felder und Kaufknopf groß genug zum Tippen, und der Browser vergrößert die Seite beim Tippen nicht", async () => {
    await visit({ size: PHONE }, async ({ tab }) => {
      await shownOrder(tab);
      for (const [what, element] of Object.entries({ Name: field("name"), "E-Mail": field("email"), Kaufknopf: buyButton("de") })) {
        const { height, font } = await tab.evaluate(`((element) => ({ height: element.getBoundingClientRect().height, font: parseFloat(getComputedStyle(element).fontSize) }))(${element})`);
        assert.ok(height >= MIN_TOUCH_PX, `${what} ist nur ${height} px hoch, nötig sind ${MIN_TOUCH_PX} px`);
        assert.ok(font >= MIN_FIELD_FONT_PX, `${what} hat nur ${font} px Schrift, nötig sind ${MIN_FIELD_FONT_PX} px`);
      }
    });
  });

  test("Auf dem Handy trifft der Finger „Anderes Konto“ auf mindestens 44 px Höhe", async () => {
    await visit({ size: PHONE, subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(EMAIL) }, async ({ tab }) => {
      await shownOrder(tab);
      const button = visibleControl(OTHER_ACCOUNT.de);
      assert.ok(await tab.evaluate(`Boolean(${button})`), "Auf der Seite fehlt der Knopf „Anderes Konto“");
      const { height } = await tab.evaluate(`(${touchArea})(${button})`);
      assert.ok(height >= MIN_TOUCH_PX, `„Anderes Konto“ ist für den Finger nur ${height} px hoch, nötig sind ${MIN_TOUCH_PX} px`);
    });
  });

  test("Auf dem Handy trifft der Finger „Gutschein einlösen“, das Feld, „Einlösen“ und „Entfernen“, und der Browser vergrößert die Seite beim Tippen nicht", async () => {
    await visit({ size: PHONE, promotionCodes: { MIDAS: discountedSession(HALF_OFF_FOR_THREE_MONTHS) } }, async ({ tab }) => {
      const assertTouchable = async (what, element) => {
        assert.ok(await tab.evaluate(`Boolean(${element})`), `Auf der Seite fehlt: ${what}`);
        const { width, height } = await tab.evaluate(`(${touchArea})(${element})`);
        assert.ok(Math.min(width, height) >= MIN_TOUCH_PX, `${what} ist für den Finger nur ${width} × ${height} px groß, nötig sind ${MIN_TOUCH_PX} px`);
      };
      await shownOrder(tab);
      await assertTouchable("Gutschein einlösen", visibleControl(VOUCHER.de.open));
      await typeVoucher(tab, "MIDAS");
      await assertTouchable("Gutscheincode", field("voucher"));
      const font = await tab.evaluate(`parseFloat(getComputedStyle(${field("voucher")}).fontSize)`);
      assert.ok(font >= MIN_FIELD_FONT_PX, `Das Gutscheinfeld hat nur ${font} px Schrift, nötig sind ${MIN_FIELD_FONT_PX} px`);
      await assertTouchable("Einlösen", visibleControl(VOUCHER.de.redeem));
      await redeemVoucher(tab, "MIDAS");
      await tab.until("„Entfernen“ steht da", `Boolean(${visibleControl(VOUCHER.de.remove)})`);
      await assertTouchable("Entfernen", visibleControl(VOUCHER.de.remove));
    });
  });
});

describe("/app/bezahlen: Jede Ansicht ist lesbar", { skip: SKIP }, () => {
  for (const { what, given, views = VIEWS, reach = shownMessage } of STATES) {
    test(`${what}: Auf Handy und Desktop ist kein Text abgeschnitten oder verdeckt, und jeder hebt sich genug vom Grund ab`, async () => {
      for (const { size, lang, browserLanguage } of views) {
        await visit({ ...given, size, browserLanguage }, async ({ tab }) => {
          await reach(tab, lang);
          await tab.settle();
          const where = `${what}, ${size.width} px, ${lang}`;
          assertContrast(await tab.evaluate(inOrderPage("textLooks()")), where);
          assertReadable(await tab.evaluate(inOrderPage("whatIsShown()")), where);
        });
      }
    });
  }
});

describe("/app/bezahlen: Der Fokus ist zu sehen", { skip: SKIP }, () => {
  test("Mit der Tabulatortaste ist jedes Bedienelement erreichbar und sieht mit Fokus anders aus als ohne", async () => {
    await visit({}, async ({ tab }) => {
      await shownOrder(tab);
      await assertEveryControlShowsFocus(tab);
    });
  });

  for (const { what, which, filled } of [
    { what: "Name", which: "name", filled: {} },
    { what: "Haken", which: "consent", filled: { name: NAME, email: EMAIL } },
  ]) {
    test(`${what} fehlt beim Absenden mit der Tastatur: Am markierten Feld ist zu sehen, dass der Fokus dort steht`, async () => {
      await visit({}, async ({ tab }) => {
        await shownOrder(tab);
        await fill(tab, filled);
        await tab.evaluate(`${buyButton("de")}.focus()`);
        await tab.press("Enter");
        await tab.until(`Der Fokus steht auf: ${what}`, `document.activeElement === ${field(which)}`);
        await tab.settle();
        const { look: withFocus } = await tab.evaluate(inOrderPage("focusedControl()"));
        await tab.evaluate("document.activeElement.blur()");
        await tab.settle();
        const without = await tab.evaluate(inOrderPage(`focusLook(${field(which)})`));
        assert.notEqual(withFocus, without, "Das als fehlend markierte Feld sieht mit Fokus genauso aus wie ohne");
      });
    });
  }
});

describe("/app/bezahlen: Das Zahlungsfeld von Stripe sieht aus wie unser Formular", { skip: SKIP }, () => {
  test(`Stripe bekommt ${FONT} als vollständige Adresse derselben Schriftdatei, die auch die Seite benutzt`, async () => {
    await visit({}, async ({ tab }) => {
      await shownOrder(tab);
      const { elementsOptions } = await seenByStripe(tab);
      const { appearance, fonts = [] } = elementsOptions[0];
      const firstFont = /^["']?([^"',]*)/.exec(appearance?.variables?.fontFamily ?? "")[1];
      assert.equal(firstFont, FONT, "Das Zahlungsfeld benutzt nicht unsere Schrift");

      const ours = fonts.filter(({ family }) => family === FONT);
      const addresses = ours.map(({ src = "" }) => /url\(\s*["']?([^"')]+)/.exec(src)?.[1] ?? src);
      assert.ok(addresses.length > 0, `Stripe bekommt keine Schriftdatei für ${FONT}`);
      const relative = addresses.filter((address) => !URL.canParse(address));
      assert.deepEqual(relative, [], "Der Rahmen von Stripe liegt auf fremder Adresse und findet eine Schrift nur mit vollständiger Adresse");
      assert.ok(addresses.some((address) => tab.requests.includes(address)), `Keine dieser Schriftdateien benutzt auch die Seite: ${addresses.join(" | ")}`);
      for (const address of addresses) {
        assert.match(new URL(address).pathname, /\.woff2$/, "Nur .woff2 gibt der Server für fremde Adressen frei");
        const content = await tab.evaluate(`(${readFile})(${JSON.stringify(address)})`);
        assert.ok(content.startsWith(WOFF2_START), `Unter ${address} liegt keine Schrift`);
      }
    });
  });
});

const RECORD_TRANSITIONS = `void (window.__uebergaenge = [], document.addEventListener("transitionrun", (event) => {
  const lasting = event.target.getAnimations().some((animation) => animation.effect.getComputedTiming().activeDuration > 50);
  if (lasting) window.__uebergaenge.push(event.propertyName);
}, true))`;

describe("/app/bezahlen: Bewegungen sind abgeschaltet", { skip: SKIP }, () => {
  for (const size of [DESKTOP, PHONE]) {
    test(`${size.width} px breit: Beim Laden, unter der Maus und beim Absenden bewegt sich nichts`, async () => {
      await visit({ size, reducedMotion: true }, async ({ tab }) => {
        await shownOrder(tab);
        await tab.evaluate(RECORD_TRANSITIONS);
        await tab.clickOn("Kaufknopf", buyButton("de"));
        await tab.until("Der Fokus steht auf dem ersten fehlenden Feld", `document.activeElement === ${field("name")}`);
        await tab.settle();
        const moved = [...(await tab.motions()), ...(await tab.evaluate("window.__uebergaenge"))];
        assert.deepEqual(moved, [], "Trotz abgeschalteter Bewegungen läuft eine Animation");
      });
    });
  }
});

describe("/app/bezahlen: Kontrastdesign von Windows", { skip: SKIP }, () => {
  for (const [what, contrastTheme] of [["helles", "light"], ["dunkles", "dark"]]) {
    test(`${what} Design: Felder, Haken und Kaufknopf haben einen sichtbaren Rand, und ein gesetzter Haken sieht anders aus als ein leerer`, async () => {
      await visit({ contrastTheme }, async ({ tab }) => {
        await shownOrder(tab);
        const faint = await faintEdges(tab, { Name: field("name"), "E-Mail": field("email"), Haken: field("consent"), Kaufknopf: buyButton("de") });
        const empty = await pictureOf(tab, field("consent"));
        await fill(tab, { consent: true });
        const ticked = await pictureOf(tab, field("consent"));
        const changed = ticked.pixels.filter((pixel, index) => contrastBetween(pixel, empty.pixels[index]) >= MIN_SHAPE_CONTRAST).length / ticked.pixels.length;
        if (changed < MIN_CHANGED_SHARE) faint.push(`gesetzter Haken gegen leeren: nur ${changed.toFixed(RATIO_DECIMALS)} der Fläche anders, nötig ${MIN_CHANGED_SHARE}`);
        assert.deepEqual(faint, [], `Im Kontrastdesign nicht zu erkennen, nötig ${MIN_SHAPE_CONTRAST}:1`);
      });
    });
  }
});

function changedShare(one, other) {
  if (one.width !== other.width || one.height !== other.height) return 1;
  return one.pixels.filter((pixel, index) => contrastBetween(pixel, other.pixels[index]) >= VISIBLE_CHANGE).length / one.pixels.length;
}

function textContrast({ pixels, width, height }) {
  const margin = OUTSIDE_PX + INSIDE_PX;
  const isInside = (position, length) => position >= margin && position < length - margin;
  const inside = pixels.filter((pixel, index) => isInside(index % width, width) && isInside(Math.floor(index / width), height));
  const amounts = Map.groupBy(inside, hexOf);
  const [ground] = [...amounts.values()].sort((one, other) => other.length - one.length)[0];
  return Math.max(...[...amounts.values()].map(([pixel]) => contrastBetween(pixel, ground)));
}

describe("/app/bezahlen: Der Kaufknopf zeigt, dass die Zahlung läuft", { skip: SKIP }, () => {
  const BUTTON = buyButton("de");
  const messageShown = (part) => `${SHOWN}.messages.some((message) => message.includes(${JSON.stringify(part)}))`;

  for (const { what, size, reducedMotion } of [
    { what: "Rechner", size: DESKTOP, reducedMotion: false },
    { what: "Handy (320 px)", size: PHONE, reducedMotion: false },
    { what: "Handy (320 px), Bewegungen abgeschaltet", size: PHONE, reducedMotion: true },
  ]) {
    test(`${what}: Bis zur Antwort sieht er deutlich anders aus und bleibt lesbar, nach einer Störung oder Ablehnung sieht er aus wie am Anfang`, async () => {
      await visit({ size, reducedMotion, ready: null }, async ({ tab, answerWith }) => {
        await shownOrder(tab);
        await fill(tab, { name: NAME, email: EMAIL, consent: true });
        const before = await pictureOf(tab, BUTTON);
        await tab.evaluate(RECORD_TRANSITIONS);

        const held = tab.hold(CONSENT_REQUEST);
        await buy(tab);
        for (let tries = 0; held.count() === 0 && tries < MOST_TRIES; tries += 1) await tab.settle();
        assert.equal(held.count(), 1, "Die Anfrage an den Server läuft nicht, der Test misst nichts");
        const locked = await pictureOf(tab, BUTTON);
        const share = changedShare(before, locked);
        assert.ok(share >= MIN_LOCKED_SHARE, `Während der Zahlung sieht der Kaufknopf aus wie vorher: nur ${share.toFixed(RATIO_DECIMALS)} seiner Fläche ist anders, nötig ${MIN_LOCKED_SHARE}`);
        const ratio = textContrast(locked);
        assert.ok(ratio >= AA_NORMAL_TEXT, `Die Schrift auf dem gesperrten Kaufknopf hat nur ${ratio.toFixed(RATIO_DECIMALS)}:1 Kontrast, nötig ${AA_NORMAL_TEXT}:1`);
        if (reducedMotion) assert.deepEqual([...(await tab.motions()), ...(await tab.evaluate("window.__uebergaenge"))], [], "Trotz abgeschalteter Bewegungen läuft eine Animation");

        held.release();
        await tab.until("Die Störung wird gemeldet", messageShown("noch einmal"));
        const afterFailure = changedShare(before, await pictureOf(tab, BUTTON));
        assert.ok(afterFailure <= MAX_NOISE_SHARE, `Nach der Störung sieht der Kaufknopf nicht wieder aus wie am Anfang: ${afterFailure.toFixed(RATIO_DECIMALS)} der Fläche ist anders`);

        answerWith({ ready: READY_TO_PAY });
        await declineAtStripe(tab, DECLINED);
        await buy(tab);
        await tab.until("Die Ablehnung wird gemeldet", messageShown(DECLINED));
        const afterDecline = changedShare(before, await pictureOf(tab, BUTTON));
        assert.ok(afterDecline <= MAX_NOISE_SHARE, `Nach der Ablehnung sieht der Kaufknopf nicht wieder aus wie am Anfang: ${afterDecline.toFixed(RATIO_DECIMALS)} der Fläche ist anders`);
      });
    });
  }

  test("Solange ein Kauf mit Karte läuft, sieht auch der Apple-Pay-Knopf anders aus, nach einer Störung wieder wie am Anfang", async () => {
    await visit({ reducedMotion: true, ready: null }, async ({ tab }) => {
      await shownOrder(tab);
      await showApplePay(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      const applePay = `${APPLE_PAY_BUTTONS}[0]`;
      const before = await pictureOf(tab, applePay);

      const held = tab.hold(CONSENT_REQUEST);
      await buy(tab);
      await tab.until("Der Kauf läuft", `${BUTTON}.disabled`);
      const locked = changedShare(before, await pictureOf(tab, applePay));
      assert.ok(locked >= MIN_LOCKED_SHARE, `Der gesperrte Apple-Pay-Knopf sieht aus wie der freie: nur ${locked.toFixed(RATIO_DECIMALS)} seiner Fläche ist anders, nötig ${MIN_LOCKED_SHARE}`);

      held.release();
      await tab.until("Die Störung wird gemeldet", messageShown("noch einmal"));
      const afterFailure = changedShare(before, await pictureOf(tab, applePay));
      assert.ok(afterFailure <= MAX_NOISE_SHARE, `Nach der Störung sieht der Apple-Pay-Knopf nicht wieder aus wie am Anfang: ${afterFailure.toFixed(RATIO_DECIMALS)} der Fläche ist anders`);
    });
  });
});
