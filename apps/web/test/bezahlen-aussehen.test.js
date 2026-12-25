import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CANCELLED,
  DESKTOP,
  HTTP,
  PAID_INVOICES,
  PAYMENT_OPEN,
  PHONE,
  PRO,
  SHOWN,
  SKIP,
  STARTER,
  buy,
  buyButton,
  field,
  json,
  paymentPage,
  runningSubscription,
  sessionOf,
  shownManagement,
  shownMessage,
  shownOrder,
} from "./bezahlseite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS } from "./kontrast.js";
import { LOOK_FUNCTIONS, colorBytes, contrastBetween, hexOf, pictureOfArea } from "./lesbarkeit.js";
import { isShown, shownText } from "./neue-seite-im-browser.js";
import { inPage, inScope, isCovered } from "./startseite-im-browser.js";

const SMALL_DESKTOP = Object.freeze({ width: 1001, height: 640 });
const LARGE_DESKTOP = Object.freeze({ width: 1920, height: 1200 });
const TABLET_SIDEWAYS = Object.freeze({ width: 1024, height: 768 });
const COMMON_PHONE = Object.freeze({ width: 390, height: 844 });
const LANGUAGES = Object.freeze({ de: "de-DE", en: "en-US" });
const PLANS_TO_BUY = Object.freeze({ starter: STARTER, business: PRO });

const WIDEST_CARD_REM = 24;
const MIN_TEXT_PX = 12;
const MIN_BADGE_PX = 11;
const MIN_LOGO_SUFFIX_PX = 9;
const LOGO_IN_HEAD_AND_FOOTER = 2;
const MIN_FIELD_FONT_PX = 16;
const MIN_TOUCH_PX = 44;
const LARGE_TEXT_CONTRAST = 3;
const ROUNDING_PX = 1;
const TOP_FIFTH = 0.2;
const RIGHT_QUARTER = 0.75;
const HALF = 2;
const PERCENT = 100;

const TALL_PAYMENT_FIELD_PX = 700;
const WHEEL_STEP_PX = 150;
const MOST_WHEEL_TURNS = 60;
const MOST_TAB_STOPS = 40;
const FROM_WINDOW_EDGE_PX = 8;

const BACK = Object.freeze({
  prices: { de: "Zurück zu den Preisen", en: "Back to pricing" },
  overview: { de: "Zurück zur Übersicht", en: "Back to overview" },
});
const ANY_BACK = [...Object.values(BACK.prices), ...Object.values(BACK.overview)];
const LEGAL_PAGES = [/kontakt@sundartha\.com$/, /impressum|imprint/, /datenschutz|privacy/, /agb|terms/, /\/kuendigen$/, /widerruf/];
const LOGO_SUFFIX = /^(?:von|by) Sundartha$/;
const BADGE = /^(?:Aktiv|Active|Gekündigt|Cancell?ed|Zahlung offen|Payment (?:open|due|pending))$/i;

const visit = paymentPage("bezahlen-aussehen-");
const managed = (subscription) => ({ subscription: runningSubscription({ invoices: PAID_INVOICES, ...subscription }) });
const percent = (share) => `${(share * PERCENT).toFixed(1)} %`;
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

const inTheCheckout = (call) =>
  inPage(call, {
    scope: "main, footer",
    functions: [...LOOK_FUNCTIONS, orderCard, textsOnCard, edges, logo, inWindowAndUncovered, hiddenAmounts, unreachableFooterLinks, cardTextPlaces, hideCardText, stopMotionsAt],
  });
const backLink = (label) => `[...document.querySelectorAll("main a")].find((link) => isShown(link) && shownText(link) === ${JSON.stringify(label)})`;

describe("/neu/app/bezahlen am Rechner: Die Bestellkarte steht links oben und lässt darunter Platz", { skip: SKIP }, () => {
  for (const { size, lowestEnd } of [
    { size: DESKTOP, lowestEnd: 0.45 },
    { size: SMALL_DESKTOP, lowestEnd: 0.46 },
  ]) {
    for (const [lang, browserLanguage] of Object.entries(LANGUAGES)) {
      test(`${nameOfSize(size)}, ${lang}: Sie steht unter dem Logo, ist höchstens ${WIDEST_CARD_REM}rem breit und endet spätestens bei ${percent(lowestEnd)} der Fensterhöhe`, async () => {
        for (const [plan, prices] of Object.entries(PLANS_TO_BUY)) {
          await visit({ size, browserLanguage, search: `?tarif=${plan}`, session: sessionOf(prices) }, async ({ tab }) => {
            await shownOrder(tab);
            const { card, mark, rem } = await tab.evaluate(inTheCheckout("({ card: edges(orderCard()), mark: edges(logo()), rem: parseFloat(getComputedStyle(document.documentElement).fontSize) })"));
            const seen = `${plan}: Karte ${JSON.stringify(card)}, Logo ${JSON.stringify(mark)}`;
            assert.ok(card.top >= mark.bottom, `Die Karte steht nicht unter dem Logo. ${seen}`);
            assert.ok(Math.abs(card.left - mark.left) <= rem, `Die Karte beginnt nicht links unter dem Logo. ${seen}`);
            assert.ok(card.width <= WIDEST_CARD_REM * rem + ROUNDING_PX, `Die Karte ist breiter als ${WIDEST_CARD_REM * rem} px. ${seen}`);
            const end = card.bottom / size.height;
            assert.ok(end <= lowestEnd, `Die Karte endet erst bei ${percent(end)} der Fensterhöhe. ${seen}`);
          });
        }
      });
    }
  }
});

describe("/neu/app/bezahlen am Rechner: Ist das Formular höher als das Fenster, rollt nur die rechte Spalte", { skip: SKIP }, () => {
  async function shownWithTallPaymentField(tab) {
    await shownOrder(tab);
    await tab.evaluate(`void (document.querySelector("main iframe").style.height = "${TALL_PAYMENT_FIELD_PX}px")`);
    await tab.settle();
    assert.equal(await tab.evaluate(inTheCheckout(`inWindowAndUncovered(${buyButton("de")})`)), false, "Der Kaufknopf ist ohne Rollen zu sehen, der Test misst nichts");
  }

  function whenAtRest(element) {
    const REST_MS = 150;
    return new Promise((done) => {
      let last = { top: element.getBoundingClientRect().top, since: performance.now() };
      const look = (now) => {
        const { top } = element.getBoundingClientRect();
        if (top !== last.top) last = { top, since: now };
        if (now - last.since >= REST_MS) done();
        else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
  }
  const untilAtRest = (tab, element) => tab.evaluate(`(${whenAtRest})(${element})`);

  async function turnWheelOverForm(tab, size) {
    await tab.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", "x": size.width - FROM_WINDOW_EDGE_PX, "y": size.height / HALF, deltaX: 0, deltaY: WHEEL_STEP_PX });
    await untilAtRest(tab, buyButton("de"));
  }

  async function turnWheelUntil(tab, size, reached) {
    for (let turns = 0; turns < MOST_WHEEL_TURNS && !(await tab.evaluate(inTheCheckout(reached))); turns += 1) await turnWheelOverForm(tab, size);
  }

  for (const size of [DESKTOP, SMALL_DESKTOP]) {
    test(`${nameOfSize(size)}, mit der Maus: Bis zum Kaufknopf bleiben alle Beträge der Bestellung sichtbar, danach kommt der Fuß mit allen Pflichtverweisen`, async () => {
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

    test(`${nameOfSize(size)}, mit der Tabulatortaste: Am Kaufknopf sind er und alle Beträge zu sehen, danach kommt jeder Verweis im Fuß ins Bild`, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownWithTallPaymentField(tab);
        const isFocused = `document.activeElement === ${buyButton("de")}`;
        for (let stops = 0; stops < MOST_TAB_STOPS && !(await tab.evaluate(isFocused)); stops += 1) await tab.press("Tab");
        assert.equal(await tab.evaluate(isFocused), true, "Mit der Tabulatortaste ist der Kaufknopf nicht zu erreichen");
        await untilAtRest(tab, buyButton("de"));
        assert.equal(await tab.evaluate(inTheCheckout(`inWindowAndUncovered(${buyButton("de")})`)), true, "Der Kaufknopf hat den Fokus, ist aber nicht zu sehen");
        assert.deepEqual(await tab.evaluate(inTheCheckout("hiddenAmounts()")), [], "Beim Kaufknopf sind diese Beträge der Bestellung nicht mehr zu sehen");

        const { footerLinks } = await tab.evaluate(SHOWN);
        const reached = [];
        for (let stops = 0; stops < footerLinks.length; stops += 1) {
          await tab.press("Tab");
          await untilAtRest(tab, "document.activeElement");
          reached.push(await tab.evaluate(inTheCheckout("inWindowAndUncovered(document.activeElement) ? document.activeElement.href : `${document.activeElement.href} (nicht im Bild)`")));
        }
        assert.deepEqual(reached, footerLinks.map(({ href }) => href), "Nach dem Kaufknopf führt die Tabulatortaste nicht sichtbar durch alle Verweise im Fuß");
      });
    });
  }
});

describe("/neu/app/bezahlen: Der Rückverweis passt zur Ansicht und steht am richtigen Platz", { skip: SKIP }, () => {
  const VIEWS = [
    { what: "Beim Buchen", labels: BACK.prices, given: {}, reach: shownOrder },
    { what: "In „Dein Abo“", labels: BACK.overview, given: managed(), reach: shownManagement },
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
      test(`${what}, ${nameOfSize(size)}: Genau „${labels.de}“ ist zu sehen und mit der Tabulatortaste erreichbar, ${place}`, async () => {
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

  test("Beim Laden und in Störungsansichten steht kein Rückverweis da", async () => {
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

describe("/neu/app/bezahlen am Rechner: Die Schrift wächst mit dem Fenster, wird aber nie zu klein", { skip: SKIP }, () => {
  test("Der Tarifname ist in einem größeren Fenster größer", async () => {
    const sizes = [];
    for (const size of [SMALL_DESKTOP, DESKTOP, LARGE_DESKTOP]) {
      await visit({ size }, async ({ tab }) => {
        await shownOrder(tab);
        sizes.push(await tab.evaluate(`parseFloat(getComputedStyle(document.querySelector("main h1")).fontSize)`));
      });
    }
    const [small, medium, large] = sizes;
    assert.ok(small < medium && medium < large, `Der Tarifname ist bei 1001, 1280 und 1920 px Breite ${sizes.join(", ")} px groß`);
  });

  const smallestAllowed = (text) => {
    if (LOGO_SUFFIX.test(text)) return MIN_LOGO_SUFFIX_PX;
    return BADGE.test(text) ? MIN_BADGE_PX : MIN_TEXT_PX;
  };
  const tooSmall = (texts) => texts.filter(({ text, fontPx }) => fontPx < smallestAllowed(text)).map(({ text, fontPx }) => `„${text}“ ${fontPx} px`);

  for (const size of [SMALL_DESKTOP, DESKTOP]) {
    test(`${nameOfSize(size)}: Bestellkarte, Formular mit Fehlermeldungen, Störung und Fuß haben mindestens ${MIN_TEXT_PX} px Schrift, nur der Logo-Zusatz darf kleiner sein`, async () => {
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

    test(`${nameOfSize(size)}: Auf der Karte des laufenden Abos hat das Abzeichen mindestens ${MIN_BADGE_PX} px Schrift, jeder andere Text ${MIN_TEXT_PX} px`, async () => {
      await visit({ ...managed(), size }, async ({ tab }) => {
        await shownManagement(tab);
        const texts = await tab.evaluate(inTheCheckout("textsOnCard()"));
        assert.equal(texts.filter(({ text }) => BADGE.test(text)).length, 1, `Auf der Karte steht kein Abzeichen, der Test misst nichts: ${texts.map(({ text }) => text).join(" | ")}`);
        assert.deepEqual(tooSmall(texts), [], "Diese Texte auf der Karte sind zu klein");
      });
    });
  }
});

describe("/neu/app/bezahlen: Felder und Knöpfe sind auf jeder Breite groß genug für den Finger", { skip: SKIP }, () => {
  for (const size of [TABLET_SIDEWAYS, SMALL_DESKTOP, PHONE]) {
    test(`${nameOfSize(size)}: Name und E-Mail haben mindestens ${MIN_FIELD_FONT_PX} px Schrift, beide Felder, Kaufknopf und Rückverweis sind mindestens ${MIN_TOUCH_PX} px hoch`, async () => {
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

describe("/neu/app/bezahlen: Auf der Bestellkarte ist jeder Text auch über dem Schimmer lesbar", { skip: SKIP }, () => {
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
    { what: "Das Abo läuft", given: managed(), reach: shownManagement },
    { what: "Das Abo ist gekündigt", given: managed(CANCELLED), reach: shownManagement },
    { what: "Eine Zahlung ist offen", given: managed(PAYMENT_OPEN), reach: shownManagement },
  ]) {
    test(`${what}: Der Tarifname hat mindestens ${LARGE_TEXT_CONTRAST}:1 Kontrast, jeder andere Text ${AA_NORMAL_TEXT}:1`, async () => {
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

  test("Mit laufendem Abo steht die Karte still, wenn Bewegungen abgeschaltet sind", async () => {
    await visit({ ...managed(), reducedMotion: true }, async ({ tab }) => {
      await shownManagement(tab);
      assert.deepEqual(await tab.motions(), [], "Trotz abgeschalteter Bewegungen läuft eine Animation");
    });
  });
});
