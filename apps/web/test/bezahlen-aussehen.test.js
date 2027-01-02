import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DESKTOP,
  HTTP,
  PHONE,
  PRO,
  SHOWN,
  SKIP,
  buy,
  buyButton,
  field,
  json,
  paymentPage,
  sessionOf,
  shownMessage,
  shownOrder,
} from "./bezahlseite.js";
import { COLOR_BESIDE_PAGE } from "./farbe-im-browser.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS } from "./kontrast.js";
import { LOGO_SUFFIX, LOOK_FUNCTIONS, MIN_TEXT_PX, colorBytes, contrastBetween, hexOf, pictureOfArea, tooSmall } from "./lesbarkeit.js";
import { isShown, shownText } from "./neue-seite-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { inPage, inScope, isCovered } from "./startseite-im-browser.js";

const SMALL_DESKTOP = Object.freeze({ width: 1001, height: 640 });
const TABLET_SIDEWAYS = Object.freeze({ width: 1024, height: 768 });
const COMMON_PHONE = Object.freeze({ width: 390, height: 844 });
const LANGUAGES = Object.freeze({ de: "de-DE", en: "en-US" });
const HALF_SCREEN = Object.freeze({ width: 900, height: 1043 });
const LARGE_WINDOW = Object.freeze({ width: 1800, height: 953 });
const IPHONE_IN_SAFARI = Object.freeze({ width: 402, height: 714 });
const SMALLEST_PHONE = Object.freeze({ width: 360, height: 640 });
const LINKS_BUTTONS_AND_LOGO = 3;
const CENTRED_WITHIN_PX = 3;

const LOGO_IN_HEAD_AND_FOOTER = 2;
const MIN_FIELD_FONT_PX = 16;
const MIN_TOUCH_PX = 44;
const LARGE_TEXT_CONTRAST = 3;
const TOP_FIFTH = 0.2;
const RIGHT_QUARTER = 0.75;
const HALF = 2;

const AUBERGINE = "rgb(85, 34, 46)";
const DARK_FOOTER = "rgb(21, 19, 15)";
const END_OF_PAGE = "document.documentElement.scrollHeight";
const START_OF_PAGE = "0";

const TALL_PAYMENT_FIELD_PX = 700;
const WHEEL_STEP_PX = 150;
const WHEEL_PX_PER_SECOND = 100_000;
const MOST_WHEEL_TURNS = 60;
const MOST_TAB_STOPS = 40;
const FROM_WINDOW_EDGE_PX = 8;
const STRIPE_SHADOW_PX = 4;

const BACK = Object.freeze({
  prices: { de: "Zurück zu den Preisen", en: "Back to pricing" },
  overview: { de: "Zurück zur Übersicht", en: "Back to overview" },
});
const ANY_BACK = [...Object.values(BACK.prices), ...Object.values(BACK.overview)];
const LEGAL_PAGES = [/kontakt@sundartha\.com$/, /impressum|imprint/, /datenschutz|privacy/, /agb|terms/, /\/kuendigen\/$/, /widerruf/];

const visitSite = paymentPage();
const visit = (given, check) => visitSite({ testuhr: true, ...given }, check);
const nameOfSize = ({ width, height }) => `${width} × ${height}`;

function orderCard() {
  const heading = document.querySelector("main h1");
  for (let box = heading; box && box.localName !== "main"; box = box.parentElement) {
    const isPainted = colorBytes(getComputedStyle(box).backgroundColor).at(-1) > 0;
    if (isPainted && box.innerText.includes("€")) return box;
  }
  throw new Error("Keine Bestellkarte: Kein gefärbter Kasten enthält Tarifname und Beträge");
}

function edges(element) {
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
}

function logo() {
  return [...document.querySelectorAll("main a")].find((link) => isShown(link) && link.innerText.trim().startsWith("Hermes"));
}

function inWindowAndUncovered(element) {
  const box = element.getBoundingClientRect();
  return box.top >= 0 && box.bottom <= innerHeight && !isCovered(element, box);
}

function hiddenAmounts() {
  const card = orderCard();
  const amounts = [...card.querySelectorAll("*")].filter((element) => element.children.length === 0 && element.textContent.includes("€") && isShown(element));
  if (amounts.length === 0) throw new Error("Auf der Bestellkarte steht kein Betrag");
  return amounts.filter((element) => !inWindowAndUncovered(element)).map(shownText);
}

function unreachableFooterLinks() {
  return [...document.querySelectorAll("footer a")].filter((link) => isShown(link) && !inWindowAndUncovered(link)).map((link) => link.href);
}

function textsOnCard() {
  const card = orderCard();
  return inScope("*")
    .filter((element) => card.contains(element) && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim()))
    .map((element) => ({ text: shownText(element), fontPx: parseFloat(getComputedStyle(element).fontSize) }));
}

function cardTextPlaces() {
  const middleOfLetters = { from: 0.2, share: 0.6 };
  const card = orderCard();
  const cardBox = card.getBoundingClientRect();
  const nodes = [];
  const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.data.trim() && isShown(walker.currentNode.parentElement)) nodes.push(walker.currentNode);
  return nodes.flatMap((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const element = node.parentElement;
    const color = colorBytes(getComputedStyle(element).color);
    return [...range.getClientRects()].filter((box) => box.width >= 1).map((box) => ({
      text: node.data.trim(),
      isPlanName: Boolean(element.closest("h1")),
      color,
      left: Math.ceil(box.left - cardBox.left),
      right: Math.floor(box.right - cardBox.left),
      top: Math.ceil(box.top - cardBox.top + box.height * middleOfLetters.from),
      bottom: Math.floor(box.top - cardBox.top + box.height * (middleOfLetters.from + middleOfLetters.share)),
    }));
  });
}

function hideCardText() {
  for (const element of orderCard().querySelectorAll("*")) {
    element.style.transition = "none";
    element.style.color = "transparent";
  }
}

function stopMotionsAt(share) {
  for (const animation of document.getAnimations()) {
    const { duration, delay } = animation.effect.getTiming();
    animation.pause();
    animation.currentTime = delay + duration * share;
  }
}

function footerLines() {
  const parts = [...document.querySelectorAll("footer a[href], footer p")].filter((part) => isShown(part) && !part.querySelector("a")).map((part) => ({ text: shownText(part), ...edges(part) }));
  const lines = [];
  for (const part of parts) {
    const middle = (part.top + part.bottom) / HALF;
    const line = lines.find((one) => middle > one.top && middle < one.bottom);
    if (line) Object.assign(line, { left: Math.min(line.left, part.left), right: Math.max(line.right, part.right), texts: [...line.texts, part.text] });
    else lines.push({ top: part.top, bottom: part.bottom, left: part.left, right: part.right, texts: [part.text] });
  }
  return lines.map((line) => ({ texts: line.texts.join(" "), middle: (line.left + line.right) / HALF }));
}

function sidesOfForm(shadowPx) {
  const texts = [...document.querySelectorAll("main form input:not([type=checkbox], [type=radio])")].filter(isShown).map(edges);
  const payment = edges(document.querySelector("main form iframe"));
  return {
    textFields: { left: Math.round(Math.min(...texts.map(({ left }) => left))), right: Math.round(Math.max(...texts.map(({ right }) => right))) },
    paymentField: { left: Math.round(payment.left + shadowPx), right: Math.round(payment.right - shadowPx) },
  };
}

const inTheCheckout = (call) =>
  inPage(call, {
    scope: "main, footer",
    functions: [...LOOK_FUNCTIONS, orderCard, textsOnCard, edges, logo, inWindowAndUncovered, hiddenAmounts, unreachableFooterLinks, cardTextPlaces, hideCardText, stopMotionsAt, footerLines, sidesOfForm],
  });
const backLink = (label) => `[...document.querySelectorAll("main a")].find((link) => isShown(link) && shownText(link) === ${JSON.stringify(label)})`;

describe("/app/bezahlen am Rechner: Ist das Formular höher als das Fenster, rollt nur die rechte Spalte", { skip: SKIP }, () => {
  async function shownWithTallPaymentField(tab) {
    await shownOrder(tab);
    await tab.evaluate(`void (document.querySelector("main iframe").style.height = "${TALL_PAYMENT_FIELD_PX}px")`);
    await tab.settle();
    assert.equal(await tab.evaluate(inTheCheckout(`inWindowAndUncovered(${buyButton("de")})`)), false, "Der Kaufknopf ist ohne Rollen zu sehen, der Test misst nichts");
  }

  async function turnWheelOverForm(tab, size) {
    const overForm = { "x": size.width - FROM_WINDOW_EDGE_PX, "y": size.height / HALF };
    await tab.cdp("Input.synthesizeScrollGesture", { ...overForm, yDistance: -WHEEL_STEP_PX, gestureSourceType: "mouse", speed: WHEEL_PX_PER_SECOND });
    await tab.settle();
  }

  async function turnWheelUntil(tab, size, reached) {
    for (let turns = 0; turns < MOST_WHEEL_TURNS && !(await tab.evaluate(inTheCheckout(reached))); turns += 1) await turnWheelOverForm(tab, size);
  }

  for (const size of [DESKTOP, SMALL_DESKTOP]) {
    test(`${nameOfSize(size)}, mit der Maus: Bis zum Kaufknopf bleiben alle Beträge der Bestellung sichtbar, danach kommt der Fuß mit allen Pflichtverweisen`, { timeout: ZEITGRENZE_MS }, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownWithTallPaymentField(tab);
        await turnWheelUntil(tab, size, `inWindowAndUncovered(${buyButton("de")})`);
        assert.equal(await tab.evaluate(inTheCheckout(`inWindowAndUncovered(${buyButton("de")})`)), true, "Mit dem Mausrad ist der Kaufknopf nicht zu erreichen");
        assert.deepEqual(await tab.evaluate(inTheCheckout("hiddenAmounts()")), [], "Beim Kaufknopf sind diese Beträge der Bestellung nicht mehr zu sehen");
        assert.equal(await tab.evaluate("scrollY"), 0, "Statt nur der rechten Spalte ist die ganze Seite gerollt");

        await turnWheelUntil(tab, size, "unreachableFooterLinks().length === 0");
        assert.deepEqual(await tab.evaluate(inTheCheckout("unreachableFooterLinks()")), [], "Mit dem Mausrad sind diese Verweise im Fuß nicht zu erreichen");
        const { footerLinks } = await tab.evaluate(SHOWN);
        const missing = LEGAL_PAGES.filter((page) => !footerLinks.some(({ href }) => page.test(href)));
        assert.deepEqual(missing, [], `Im Fuß fehlen Pflichtverweise (da sind: ${footerLinks.map(({ href }) => href).join(" ")})`);
      });
    });

    test(`${nameOfSize(size)}, mit der Tabulatortaste: Am Kaufknopf sind er und alle Beträge zu sehen, danach kommt jeder Verweis im Fuß ins Bild`, { timeout: ZEITGRENZE_MS }, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownWithTallPaymentField(tab);
        const isFocused = `document.activeElement === ${buyButton("de")}`;
        for (let stops = 0; stops < MOST_TAB_STOPS && !(await tab.evaluate(isFocused)); stops += 1) await tab.press("Tab");
        assert.equal(await tab.evaluate(isFocused), true, "Mit der Tabulatortaste ist der Kaufknopf nicht zu erreichen");
        assert.equal(await tab.evaluate(inTheCheckout(`inWindowAndUncovered(${buyButton("de")})`)), true, "Der Kaufknopf hat den Fokus, ist aber nicht zu sehen");
        assert.deepEqual(await tab.evaluate(inTheCheckout("hiddenAmounts()")), [], "Beim Kaufknopf sind diese Beträge der Bestellung nicht mehr zu sehen");

        const { footerLinks } = await tab.evaluate(SHOWN);
        const reached = [];
        for (let stops = 0; stops < footerLinks.length; stops += 1) {
          await tab.press("Tab");
          reached.push(await tab.evaluate(inTheCheckout("inWindowAndUncovered(document.activeElement) ? document.activeElement.href : `${document.activeElement.href} (nicht im Bild)`")));
        }
        assert.deepEqual(reached, footerLinks.map(({ href }) => href), "Nach dem Kaufknopf führt die Tabulatortaste nicht sichtbar durch alle Verweise im Fuß");
      });
    });
  }
});

describe("/app/bezahlen: Der Rückverweis passt zur Ansicht und steht am richtigen Platz", { skip: SKIP }, () => {
  const VIEWS = [
    { what: "Beim Buchen", labels: BACK.prices, given: {}, reach: shownOrder },
  ];
  const seenBackLinks = async (tab) => {
    const { links } = await tab.evaluate(SHOWN);
    return links.map(({ text }) => text).filter((text) => ANY_BACK.includes(text));
  };

  async function backLinksByKeyboard(tab) {
    const stops = [];
    for (let stop = 0; stop < MOST_TAB_STOPS; stop += 1) {
      await tab.press("Tab");
      stops.push(await tab.evaluate(`document.activeElement?.closest("footer") ? "Fuß" : (document.activeElement?.innerText ?? "").trim()`));
      if (stops.at(-1) === "Fuß") break;
    }
    return stops.filter((text) => ANY_BACK.includes(text));
  }

  for (const { what, labels, given, reach } of VIEWS) {
    for (const size of [DESKTOP, SMALL_DESKTOP, COMMON_PHONE, PHONE]) {
      const isPhone = size.width <= COMMON_PHONE.width;
      const place = isPhone ? "in der Zeile des Logos" : "oben rechts auf der hellen Seite";
      test(`${what}, ${nameOfSize(size)}: Genau „${labels.de}“ ist zu sehen und mit der Tabulatortaste erreichbar, ${place}`, { timeout: ZEITGRENZE_MS }, async () => {
        for (const [lang, browserLanguage] of Object.entries(LANGUAGES)) {
          await visit({ ...given, size, browserLanguage }, async ({ tab }) => {
            await reach(tab);
            assert.deepEqual(await seenBackLinks(tab), [labels[lang]], "Es ist nicht genau der eine passende Rückverweis zu sehen");
            const { back, mark, card } = await tab.evaluate(inTheCheckout(`({ back: edges(${backLink(labels[lang])}), mark: edges(logo()), card: edges(orderCard()) })`));
            const seen = `${lang}: Rückverweis ${JSON.stringify(back)}, Logo ${JSON.stringify(mark)}, Karte ${JSON.stringify(card)}`;
            if (isPhone) {
              const middle = (back.top + back.bottom) / HALF;
              assert.ok(middle > mark.top && middle < mark.bottom && back.left >= mark.right, `Der Rückverweis steht nicht rechts neben dem Logo in derselben Zeile. ${seen}`);
            } else {
              assert.ok(back.left > card.right && (back.left + back.right) / HALF > size.width * RIGHT_QUARTER, `Der Rückverweis steht nicht rechts auf der hellen Seite. ${seen}`);
              assert.ok(back.bottom <= size.height * TOP_FIFTH, `Der Rückverweis steht nicht oben. ${seen}`);
            }
            assert.deepEqual(await backLinksByKeyboard(tab), [labels[lang]], "Die Tabulatortaste hält nicht genau einmal an einem Rückverweis");
          });
        }
      });
    }
  }

  test("Beim Laden und in Störungsansichten steht kein Rückverweis da", { timeout: ZEITGRENZE_MS }, async () => {
    await visit({ subscription: null }, async ({ tab }) => {
      await shownMessage(tab);
      const held = tab.hold(/\/billing\/subscription$/);
      await tab.reload();
      await tab.until("Die Seite lädt den Stand des Abos", `${SHOWN}.messages.length > 0`);
      assert.equal(held.count(), 1, "Die Seite wartet nicht auf den Server, der Test misst nichts");
      assert.deepEqual(await seenBackLinks(tab), [], "Beim Laden");
      held.release();
    });
    for (const [what, given] of [
      ["Der Stand des Abos lässt sich nicht laden", { subscription: json(HTTP.serverError, {}) }],
      ["Das Zahlungsfeld lädt nicht", { checkout: json(HTTP.unavailable, {}) }],
      ["Das Abo ist unklar", { subscription: json(HTTP.conflict, { error: "subscription_unclear" }) }],
    ]) {
      await visit(given, async ({ tab }) => {
        await shownMessage(tab);
        assert.deepEqual(await seenBackLinks(tab), [], what);
      });
    }
  });
});

describe("/app/bezahlen am Rechner: Die Schrift wächst mit dem Fenster, wird aber nie zu klein", { skip: SKIP }, () => {
  for (const size of [SMALL_DESKTOP, DESKTOP]) {
    test(`${nameOfSize(size)}: Bestellkarte, Formular mit Fehlermeldungen, Störung und Fuß haben mindestens ${MIN_TEXT_PX} px Schrift, nur der Logo-Zusatz darf kleiner sein`, { timeout: ZEITGRENZE_MS }, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownOrder(tab);
        await buy(tab);
        await tab.settle();
        const { texts } = await tab.evaluate(inTheCheckout("whatIsShown()"));
        assert.equal(texts.filter(({ text }) => LOGO_SUFFIX.test(text)).length, LOGO_IN_HEAD_AND_FOOTER, "Der Logo-Zusatz steht nicht im Kopf und im Fuß, der Test misst nichts");
        assert.deepEqual(tooSmall(texts), [], "Diese Texte sind zu klein");
      });
      await visit({ size, subscription: json(HTTP.serverError, {}) }, async ({ tab }) => {
        await shownMessage(tab);
        const { texts } = await tab.evaluate(inTheCheckout("whatIsShown()"));
        assert.deepEqual(tooSmall(texts), [], "Diese Texte der Störungsansicht sind zu klein");
      });
    });
  }
});

describe("/app/bezahlen am Rechner, am halben Bildschirm und am Handy: Der Fuß steht mittig wie im Kundenbereich", { skip: SKIP }, () => {
  for (const [lang, size] of [["de", LARGE_WINDOW], ["en", TABLET_SIDEWAYS], ["de", HALF_SCREEN], ["en", HALF_SCREEN], ["de", COMMON_PHONE], ["en", COMMON_PHONE]]) {
    test(`${nameOfSize(size)} (${lang}): Verweise, die zwei Knöpfe zum Kündigen und Widerrufen und die Marke stehen je Zeile mittig im schwarzen Balken`, { timeout: ZEITGRENZE_MS }, async () => {
      await visit({ size, browserLanguage: LANGUAGES[lang] }, async ({ tab }) => {
        await shownOrder(tab);
        const lines = await tab.evaluate(inTheCheckout("footerLines()"));
        const offCentre = lines.filter((line) => Math.abs(line.middle - size.width / HALF) > CENTRED_WITHIN_PX);
        assert.ok(lines.length > 1, `Im Fuß steht nur eine Zeile: ${JSON.stringify(lines)}`);
        assert.deepEqual(offCentre, [], `Mitte des Fensters bei ${size.width / HALF} px`);
      });
    });
  }

  for (const lang of ["de", "en"]) {
    test(`${nameOfSize(SMALLEST_PHONE)} (${lang}): Die vier Verweise stehen in einer Zeile, darunter die zwei Knöpfe, darunter die Marke`, { timeout: ZEITGRENZE_MS }, async () => {
      await visit({ size: SMALLEST_PHONE, browserLanguage: LANGUAGES[lang] }, async ({ tab }) => {
        await shownOrder(tab);
        const lines = await tab.evaluate(inTheCheckout("footerLines()"));
        assert.equal(lines.length, LINKS_BUTTONS_AND_LOGO, `Im Fuß stehen diese Zeilen: ${lines.map(({ texts }) => texts).join(" | ")}`);
      });
    });
  }
});

async function scrollTo(tab, place) {
  await tab.evaluate(`scrollTo({ top: ${place}, behavior: "instant" })`);
  await tab.settle();
}

describe("/app/bezahlen am Handy: Die Farbe neben der Seite, die Safari hinter der Uhr und unter dem Seitenende zeigt", { skip: SKIP }, () => {
  test("Rollt jemand von der Bestellung ans Seitenende, wird die Fläche von Aubergine so dunkel wie der Fuß darüber, und zurück am Anfang ist sie wieder aubergine", { timeout: ZEITGRENZE_MS }, async () => {
    await visit({ size: IPHONE_IN_SAFARI }, async ({ tab }) => {
      await shownOrder(tab);
      await tab.settle();
      assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), AUBERGINE, "Ganz oben");
      await scrollTo(tab, END_OF_PAGE);
      assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), DARK_FOOTER, "Am Seitenende");
      await scrollTo(tab, START_OF_PAGE);
      assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), AUBERGINE, "Zurück am Anfang");
    });
  });
});

describe("/app/bezahlen: Das Kartenfeld von Stripe schließt links und rechts mit den Feldern darüber ab", { skip: SKIP }, () => {
  for (const size of [LARGE_WINDOW, HALF_SCREEN, COMMON_PHONE, PHONE]) {
    test(`${nameOfSize(size)}: Name, E-Mail und Kartenfeld haben dieselben Kanten, und nichts ragt seitlich aus dem Fenster`, { timeout: ZEITGRENZE_MS }, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownOrder(tab);
        const { textFields, paymentField } = await tab.evaluate(inTheCheckout(`sidesOfForm(${STRIPE_SHADOW_PX})`));
        assert.deepEqual(paymentField, textFields, "Kanten des Kartenfelds gegen Kanten der Felder darüber");
        assert.equal(await tab.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"), 0, "So viele Pixel lässt sich die Seite seitlich schieben");
      });
    });
  }
});

describe("/app/bezahlen: Felder und Knöpfe sind auf jeder Breite groß genug für den Finger", { skip: SKIP }, () => {
  for (const size of [TABLET_SIDEWAYS, SMALL_DESKTOP, PHONE]) {
    test(`${nameOfSize(size)}: Name und E-Mail haben mindestens ${MIN_FIELD_FONT_PX} px Schrift, beide Felder, Kaufknopf und Rückverweis sind mindestens ${MIN_TOUCH_PX} px hoch`, { timeout: ZEITGRENZE_MS }, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownOrder(tab);
        const controls = { Name: field("name"), "E-Mail": field("email"), Kaufknopf: buyButton("de"), Rückverweis: backLink(BACK.prices.de) };
        for (const [what, element] of Object.entries(controls)) {
          const { height, font } = await tab.evaluate(inTheCheckout(`((element) => ({ height: edges(element).height, font: parseFloat(getComputedStyle(element).fontSize) }))(${element})`));
          assert.ok(height >= MIN_TOUCH_PX, `${what} ist nur ${height} px hoch`);
          if (what === "Name" || what === "E-Mail") assert.ok(font >= MIN_FIELD_FONT_PX, `${what} hat nur ${font} px Schrift`);
        }
      });
    });
  }
});

describe("/app/bezahlen: Auf der Bestellkarte ist jeder Text auch über dem Schimmer lesbar", { skip: SKIP }, () => {
  const MOMENTS = { "am Anfang der Bewegung": 0, "in der Mitte der Bewegung": 0.5, "am Ende der Bewegung": 1 };

  function weakestContrast({ pixels, width }, { color, left, right, top, bottom }) {
    const grounds = new Map();
    for (let row = top; row < bottom; row += 1) {
      for (const pixel of pixels.slice(row * width + left, row * width + right)) grounds.set(hexOf(pixel), pixel);
    }
    return Math.min(...[...grounds.values()].map((ground) => contrastBetween(color, ground)));
  }

  for (const { what, given, reach } of [
    { what: "Beim Buchen", given: { search: "?tarif=business", session: sessionOf(PRO) }, reach: shownOrder },
  ]) {
    test(`${what}: Der Tarifname hat mindestens ${LARGE_TEXT_CONTRAST}:1 Kontrast, jeder andere Text ${AA_NORMAL_TEXT}:1`, { timeout: ZEITGRENZE_MS }, async () => {
      for (const size of [DESKTOP, COMMON_PHONE]) {
        await visit({ ...given, size }, async ({ tab }) => {
          await reach(tab);
          await tab.evaluate(inTheCheckout(`orderCard().scrollIntoView({ block: "nearest", behavior: "instant" })`));
          const places = await tab.evaluate(inTheCheckout("cardTextPlaces()"));
          assert.ok(places.some(({ isPlanName }) => isPlanName) && places.some(({ text }) => text.includes("€")), "Tarifname oder Betrag fehlen, der Test misst nichts");
          await tab.evaluate(inTheCheckout("hideCardText()"));
          for (const [moment, share] of Object.entries(MOMENTS)) {
            await tab.evaluate(inTheCheckout(`stopMotionsAt(${share})`));
            const { left, top, width, height } = await tab.evaluate(inTheCheckout("edges(orderCard())"));
            const card = await pictureOfArea(tab, { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) });
            const faint = places
              .map((place) => ({ ...place, ratio: weakestContrast(card, place) }))
              .filter(({ ratio, isPlanName }) => !(ratio >= (isPlanName ? LARGE_TEXT_CONTRAST : AA_NORMAL_TEXT)))
              .map(({ text, ratio }) => `„${text}“ ${ratio.toFixed(RATIO_DECIMALS)}:1`);
            assert.deepEqual(faint, [], `Zu wenig Kontrast, ${size.width} px, ${moment}`);
          }
        });
      }
    });
  }
});
