import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DESKTOP,
  EMAIL,
  CANCELLED,
  HTTP,
  NAME,
  PAID_INVOICES,
  PAYMENT_OPEN,
  PHONE,
  PLAN_PRICES,
  PRO_UNTIL_STARTER,
  READY_TO_PAY,
  SHOWN,
  SKIP,
  WITHOUT_SUBSCRIPTION,
  buy,
  buyButton,
  field,
  fill,
  json,
  paymentPage,
  runningSubscription,
  shownManagement,
  shownMessage,
  shownOrder,
  upgradePreview,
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
import { assertReadable, inPage, inScope } from "./startseite-im-browser.js";
import { account } from "./neuer-kundenbereich-im-browser.js";
import { declineAtStripe, seenByStripe } from "./stripe-attrappe.js";

const NARROWEST_SIDE_BY_SIDE = Object.freeze({ width: 1001, height: 800 });
const CAMERA_CUTOUT_PX = 47;
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const WIDEST_STACKED = Object.freeze({ width: 1000, height: 800 });
const MIN_TOUCH_PX = 44;
const MIN_FIELD_FONT_PX = 16;
const HALF = 2;
const WOFF2_START = "wOF2";
const FONT = "Space Grotesk";
const MIN_CHANGED_SHARE = 0.05;
const MOST_TRIES = 100;
const INSIDE_PX = 8;
const VISIBLE_CHANGE = 1.5;
const MIN_LOCKED_SHARE = 0.1;
const MAX_NOISE_SHARE = 0.02;
const CONSENT_REQUEST = /\/checkout-bereit$/;
const DECLINED = "Deine Karte wurde abgelehnt.";
const ACCOUNT_EXISTS = json(HTTP.conflict, { error: "account_exists" });

const visit = paymentPage("bezahlen-gestaltung-");

async function readFile(address) {
  const file = await fetch(address);
  return file.text();
}

function positions() {
  const around = (elements) => {
    const boxes = elements.map((element) => element.getBoundingClientRect());
    const edge = (name, pick) => pick(...boxes.map((box) => box[name]));
    return { left: edge("left", Math.min), right: edge("right", Math.max), top: edge("top", Math.min), bottom: edge("bottom", Math.max) };
  };
  return {
    amounts: around(inScope("*").filter((element) => element.children.length === 0 && element.textContent.includes("€") && !element.closest("form"))),
    form: around(inScope("input, iframe, form button")),
    windowHeight: innerHeight,
  };
}

const inOrderPage = (call) => inPage(call, { scope: "main", functions: [...LOOK_FUNCTIONS, positions] });

async function shownWithTalkTime(tab) {
  await tab.until("Die verbrauchte Gesprächszeit steht da", `/\\d\\s?%/.test(${SHOWN}.text)`);
  return shownManagement(tab);
}

const managed = (subscription) => ({
  subscription: runningSubscription({ invoices: PAID_INVOICES, ...subscription }),
  state: (language) => json(HTTP.ok, JSON.parse(account({ language }).body)),
});

const CANCEL_NOW = /^(?:Jetzt kündigen|Cancel now)$/i;
const NOT_SAVED = /Kündigung ist nicht gespeichert|cancellation (?:is|was|has) not (?:been )?saved/i;
const cancelAreaOpen = (tab) => tab.until("Der Kündigungsbereich ist offen", `Boolean(${visibleControl(CANCEL_NOW)})`);

const UPGRADE_CENTS = 355;
const PREVIEW_DATE = 1_799_000_123;
const SWITCH_TO_PRO = /^(?:Jetzt für .+ zu Pro wechseln|Switch to Pro now for .+)$/i;
const PAYMENT_FAILED = /Zahlung hat nicht geklappt|payment (?:did not|didn[’']t) (?:go through|work)/i;
const PAYMENT_RUNNING = /Zahlung läuft noch|payment is still/i;
const offered = (subscription, upgrade) => ({ ...managed(subscription), preview: upgradePreview(UPGRADE_CENTS, PREVIEW_DATE), plans: PLAN_PRICES, upgrade });
const offerShown = (tab) => tab.until("Der Knopf zum Wechsel zu Pro steht da", `Boolean(${visibleControl(SWITCH_TO_PRO)})`);
const afterSwitching = (pattern) => async (tab) => {
  await offerShown(tab);
  await tab.evaluate(`${visibleControl(SWITCH_TO_PRO)}.click()`);
  await tab.until(`Eine Meldung sagt ${pattern}`, `${pattern}.test(${SHOWN}.text)`);
};

const PRO_RUNNING = Object.freeze({ planSlug: "business", priceCents: 999 });
const SWITCH_TO_STARTER = /^(?:Zu Starter wechseln|Switch to Starter)$/i;
const STAY_ON_PRO = /^(?:Bei Pro bleiben|Stay on Pro)$/i;
const DOWNGRADE_FAILED = json(HTTP.badGateway, { error: "billing_unavailable" });
const starterOffered = (subscription) => ({ ...managed({ ...PRO_RUNNING, ...subscription }), plans: PLAN_PRICES, downgrade: DOWNGRADE_FAILED });
const buttonShown = (pattern) => (tab) => tab.until(`Der Knopf ${pattern} steht da`, `Boolean(${visibleControl(pattern)})`);

const CHANGE_METHOD = /^(?:(?:Zahlungsmittel )?ändern|(?:change|update)(?: payment method)?)$/i;
const SAVE_METHOD = /^(?:(?:Neues )?Zahlungsmittel )?speichern(?:\s|$)|^save(?:\s|$)/i;
const METHOD_SAVED = /Zahlungsmittel ist (?:jetzt )?gespeichert|payment method (?:is|has been|was) (?:now )?saved/i;
const changing = (subscription) => ({
  ...managed(subscription),
  setup: json(HTTP.ok, { clientSecret: "seti_attrappe_secret_attrappe" }),
  confirmMethod: json(HTTP.paymentRequired, { error: "payment_failed" }),
});
async function methodFieldShown(tab) {
  await buttonShown(CHANGE_METHOD)(tab);
  await tab.evaluate(`${visibleControl(CHANGE_METHOD)}.click()`);
  await tab.until("Das Zahlungsfeld und der Knopf zum Speichern stehen da", `${SHOWN}.paymentFields === 1 && ${visibleControl(SAVE_METHOD)}?.disabled === false`);
}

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
  { what: "Die Zahlung ist gescheitert", given: { search: "?sub=failed" }, reach: shownOrder },
  { what: "Der Stand des Abos lässt sich nicht laden", given: { subscription: json(HTTP.serverError, {}) } },
  { what: "Das Zahlungsfeld lädt nicht", given: { checkout: json(HTTP.unavailable, {}) } },
  { what: "Buchen ist nicht möglich", given: { checkout: json(HTTP.forbidden, {}) } },
  { what: "Das Abo ist unklar", given: { subscription: json(HTTP.conflict, { error: "subscription_unclear" }) } },
  { what: "Bezahlt, aber das Konto gibt es schon", given: { search: "?sub=account_exists" } },
  { what: "Die Zahlung wird geprüft", given: { search: "?card=error" } },
  { what: "Das Abo läuft", given: managed(), reach: shownWithTalkTime },
  { what: "Das Abo ist gekündigt", given: managed(CANCELLED), reach: shownWithTalkTime },
  { what: "Starter läuft, mit Angebot für Pro", given: offered(), reach: offerShown },
  { what: "Starter ist gekündigt, mit Angebot für Pro", given: offered(CANCELLED), reach: offerShown },
  { what: "Der Wechsel zu Pro ist an der Zahlung gescheitert", given: offered({}, json(HTTP.paymentRequired, { error: "payment_failed" })), reach: afterSwitching(PAYMENT_FAILED) },
  { what: "Die Zahlung für Pro läuft noch", given: offered({}, json(HTTP.ok, { status: "processing" })), reach: afterSwitching(PAYMENT_RUNNING) },
  { what: "Pro läuft, mit Wechsel zu Starter", given: starterOffered(), reach: buttonShown(SWITCH_TO_STARTER) },
  { what: "Pro ist gekündigt, mit Wechsel zu Starter", given: starterOffered(CANCELLED), reach: buttonShown(SWITCH_TO_STARTER) },
  {
    what: "Der Wechsel zu Starter ist gescheitert",
    given: starterOffered(),
    async reach(tab) {
      await buttonShown(SWITCH_TO_STARTER)(tab);
      await tab.evaluate(`${visibleControl(SWITCH_TO_STARTER)}.click()`);
      await tab.until("Die Störung wird gemeldet", `${SHOWN}.messages.length > 0`);
    },
  },
  { what: "Pro läuft, Starter ist vorgemerkt, mit „Bei Pro bleiben“", given: managed(PRO_UNTIL_STARTER), reach: buttonShown(STAY_ON_PRO) },
  {
    what: "Der Kündigungsbereich ist offen, Starter ist vorgemerkt",
    given: { ...managed(PRO_UNTIL_STARTER), search: "#kuendigen" },
    reach: cancelAreaOpen,
  },
  { what: "Eine Zahlung ist offen", given: managed(PAYMENT_OPEN), reach: shownWithTalkTime },
  { what: "Zahlungsmittel ändern, das Feld ist offen", given: changing(), reach: methodFieldShown },
  { what: "Zahlungsmittel ändern bei offener Zahlung, das Feld ist offen", given: changing(PAYMENT_OPEN), reach: methodFieldShown },
  {
    what: "Das neue Zahlungsmittel ist gespeichert, die Zahlung gescheitert",
    given: changing(PAYMENT_OPEN),
    async reach(tab) {
      await methodFieldShown(tab);
      await tab.evaluate(`${visibleControl(SAVE_METHOD)}.click()`);
      await tab.until("Die gescheiterte Zahlung wird gemeldet", `${METHOD_SAVED}.test(${SHOWN}.text)`);
    },
  },
  { what: "Der Kündigungsbereich ist offen", given: { ...managed(), search: "#kuendigen" }, reach: cancelAreaOpen },
  {
    what: "Die Kündigung ist nicht gespeichert",
    given: { ...managed(), search: "#kuendigen", cancel: json(HTTP.badGateway, { error: "billing_unavailable" }) },
    async reach(tab) {
      await cancelAreaOpen(tab);
      await tab.evaluate(`${visibleControl(CANCEL_NOW)}.click()`);
      await tab.until("Die Störung wird gemeldet", `${NOT_SAVED}.test(${SHOWN}.text)`);
    },
  },
  {
    what: "Kündigen ohne Anmeldung",
    given: { search: "#kuendigen" },
    reach: (tab) => tab.until("Der Weg zur Anmeldung steht da", `Boolean(${visibleControl(/^(?:Zum Kündigen anmelden|Sign in to cancel)$/i)})`),
  },
  {
    what: "Kündigen ohne laufendes Abo",
    given: { search: "#kuendigen", subscription: WITHOUT_SUBSCRIPTION },
    reach: (tab) => tab.until("Der Verweis auf /kuendigen steht da", `${SHOWN}.links.some(({ href }) => new URL(href).pathname === "/kuendigen")`),
  },
];
const VIEWS = [
  { size: PHONE, lang: "de", browserLanguage: "de-DE" },
  { size: PHONE, lang: "en", browserLanguage: "en-US" },
  { size: DESKTOP, lang: "de", browserLanguage: "de-DE" },
];

describe("/neu/app/bezahlen: Aufteilung auf Handy und Desktop", { skip: SKIP }, () => {
  for (const size of [DESKTOP, NARROWEST_SIDE_BY_SIDE]) {
    test(`${size.width} px breit: Links steht die Bestellung mit den Beträgen, rechts daneben das Formular, beides ohne Rollen zu sehen`, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownOrder(tab);
        const { amounts, form, windowHeight } = await tab.evaluate(inOrderPage("positions()"));
        const seen = JSON.stringify({ amounts, form });
        assert.ok(amounts.right <= form.left, `Das Formular steht nicht rechts neben den Beträgen: ${seen}`);
        assert.ok(amounts.bottom <= windowHeight && form.top < windowHeight, `Beträge oder Formular beginnen erst unterhalb des Fensters: ${seen}`);
        assertReadable(await tab.evaluate(inOrderPage("whatIsShown()")), `${size.width} px`);
      });
    });
  }

  for (const size of [WIDEST_STACKED, PHONE]) {
    test(`${size.width} px breit: Zuerst kommt die Bestellung mit den Beträgen, darunter das Formular`, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownOrder(tab);
        const { amounts, form } = await tab.evaluate(inOrderPage("positions()"));
        assert.ok(amounts.bottom <= form.top, `Das Formular steht nicht unter den Beträgen: ${JSON.stringify({ amounts, form })}`);
      });
    });
  }

  test("Quer gehaltenes Handy mit Kamera-Aussparung: Weder Logo und „Zurück zu den Preisen“ noch die Bestellung liegen darunter", async () => {
    await visit({ size: PHONE_SIDEWAYS, cutout: CAMERA_CUTOUT_PX }, async ({ tab }) => {
      await shownOrder(tab);
      assertClearOfCutout(await tab.evaluate(inOrderPage("whatIsShown()")), { path: "/neu/app/bezahlen", cutout: CAMERA_CUTOUT_PX });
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
});

describe("/neu/app/bezahlen: Jede Ansicht ist lesbar", { skip: SKIP }, () => {
  for (const { what, given, reach = shownMessage } of STATES) {
    test(`${what}: Auf Handy und Desktop ist kein Text abgeschnitten oder verdeckt, und jeder hebt sich genug vom Grund ab`, async () => {
      for (const { size, lang, browserLanguage } of VIEWS) {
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

describe("/neu/app/bezahlen: Der Fokus ist zu sehen", { skip: SKIP }, () => {
  test("Mit der Tabulatortaste ist jedes Bedienelement erreichbar und sieht mit Fokus anders aus als ohne", async () => {
    await visit({}, async ({ tab }) => {
      await shownOrder(tab);
      await assertEveryControlShowsFocus(tab);
    });
  });

  test("Mit laufendem Abo ist jeder Verweis, auch der auf jede Rechnung, mit der Tabulatortaste erreichbar und zeigt den Fokus", async () => {
    await visit(managed(), async ({ tab }) => {
      const { links } = await shownWithTalkTime(tab);
      assert.equal(links.filter(({ href }) => href.endsWith("/pdf")).length, PAID_INVOICES.length, "Die Rechnungen fehlen, der Test misst nichts");
      await assertEveryControlShowsFocus(tab);
    });
  });

  for (const [what, given] of [
    ["Kündigungsbereich", { ...managed(), search: "#kuendigen" }],
    ["Gekündigtes Abo mit „Kündigung zurücknehmen“", managed(CANCELLED)],
    ["Angebot für Pro", offered()],
    ["Wechsel zu Starter", starterOffered()],
    ["Vorgemerkter Starter mit „Bei Pro bleiben“", managed(PRO_UNTIL_STARTER)],
    ["Offene Zahlung", managed(PAYMENT_OPEN)],
  ]) {
    test(`${what}: Jedes Bedienelement ist mit der Tabulatortaste erreichbar und zeigt den Fokus`, async () => {
      await visit(given, async ({ tab }) => {
        await tab.until("Der Knopf zum Kündigen, Zurücknehmen oder Wechseln steht da", `Boolean(${visibleControl(/^(?:Jetzt kündigen|Verträge hier kündigen|Kündigung zurücknehmen|Jetzt für .+ zu Pro wechseln|Zu Starter wechseln|Bei Pro bleiben)$/i)})`);
        await shownWithTalkTime(tab);
        await assertEveryControlShowsFocus(tab);
      });
    });
  }

  test("Zahlungsmittel ändern: Auch mit offenem Feld ist jedes Bedienelement mit der Tabulatortaste erreichbar und zeigt den Fokus", async () => {
    await visit(changing(PAYMENT_OPEN), async ({ tab }) => {
      await methodFieldShown(tab);
      await tab.settle();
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

describe("/neu/app/bezahlen: Das Zahlungsfeld von Stripe sieht aus wie unser Formular", { skip: SKIP }, () => {
  test("Stripe bekommt die Farben unserer Felder, des Hinweises und des Kaufknopfs", async () => {
    await visit({}, async ({ tab }) => {
      await shownOrder(tab);
      await buy(tab);
      const { elementsOptions } = await seenByStripe(tab);
      const given = elementsOptions[0].appearance?.variables ?? {};
      const ours = {
        colorText: [field("name"), "color"],
        colorBackground: [field("name"), "backgroundColor"],
        colorPrimary: [buyButton("de"), "backgroundColor"],
        colorDanger: [`document.getElementById(${field("name")}.getAttribute("aria-describedby"))`, "color"],
      };
      for (const [name, [element, property]] of Object.entries(ours)) {
        const expected = await tab.evaluate(inOrderPage(`colorBytes(getComputedStyle(${element}).${property})`));
        const actual = await tab.evaluate(inOrderPage(`colorBytes(${JSON.stringify(given[name] ?? "")})`));
        assert.deepEqual(actual, expected, `${name} ist bei Stripe „${given[name]}“, unser Formular hat ${hexOf(expected)}`);
      }
    });
  });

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

describe("/neu/app/bezahlen: Bewegungen sind abgeschaltet", { skip: SKIP }, () => {
  for (const size of [DESKTOP, PHONE]) {
    test(`${size.width} px breit: Beim Laden, unter der Maus und beim Absenden bewegt sich nichts`, async () => {
      await visit({ size, reducedMotion: true }, async ({ tab }) => {
        await shownOrder(tab);
        await tab.evaluate(RECORD_TRANSITIONS);
        const [left, top] = await tab.evaluate(`((button) => {
          button.scrollIntoView({ block: "center", behavior: "instant" });
          const box = button.getBoundingClientRect();
          return [box.left + box.width / ${HALF}, box.top + box.height / ${HALF}];
        })(${buyButton("de")})`);
        await tab.clickAt(left, top);
        await tab.until("Der Fokus steht auf dem ersten fehlenden Feld", `document.activeElement === ${field("name")}`);
        await tab.settle();
        const moved = [...(await tab.motions()), ...(await tab.evaluate("window.__uebergaenge"))];
        assert.deepEqual(moved, [], "Trotz abgeschalteter Bewegungen läuft eine Animation");
      });
    });
  }
});

describe("/neu/app/bezahlen: Kontrastdesign von Windows", { skip: SKIP }, () => {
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

describe("/neu/app/bezahlen: Der Kaufknopf zeigt, dass die Zahlung läuft", { skip: SKIP }, () => {
  const BUTTON = `document.querySelector("main form button")`;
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
});
