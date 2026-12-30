import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DESKTOP,
  EMAIL,
  HTTP,
  NAME,
  PHONE,
  SHOWN,
  SKIP,
  WITHOUT_SUBSCRIPTION,
  buy,
  checkoutReady,
  confirmedPurchases,
  fill,
  json,
  paymentPage,
  shownMessage,
  shownOrder,
  visibleControl,
} from "./bezahlseite.js";
import { isShown } from "./neue-seite-im-browser.js";
import { inPage, inScope } from "./startseite-im-browser.js";

const SMALL_DESKTOP = Object.freeze({ width: 1001, height: 640 });
const WIDEST_STACKED = Object.freeze({ width: 639, height: 800 });
const COMMON_PHONE = Object.freeze({ width: 390, height: 844 });
const WIDEST_BAND = Object.freeze({ width: 1000, height: 800 });
const HALF_SCREEN = Object.freeze({ width: 900, height: 1043 });
const NARROW_HALF_SCREEN = Object.freeze({ width: 740, height: 990 });
const NARROWEST_BAND = Object.freeze({ width: 640, height: 900 });
const SIDE_BY_SIDE = Object.freeze([DESKTOP, SMALL_DESKTOP]);
const IN_BAND = Object.freeze([WIDEST_BAND, HALF_SCREEN, NARROW_HALF_SCREEN, NARROWEST_BAND]);
const STACKED = Object.freeze([WIDEST_STACKED, COMMON_PHONE, PHONE]);
const LOW_WINDOWS = Object.freeze([{ width: 1100, height: 360 }, { width: 1100, height: 400 }, { width: 1100, height: 440 }, { width: 1280, height: 480 }, { width: 1920, height: 400 }]);
const LANGUAGES = Object.freeze({ de: "de-DE", en: "en-US" });
const nameOfSize = ({ width, height }) => `${width} × ${height}`;

const RECEIVER = Object.freeze({ drawing: ["hoerer"], sign: { de: /Hörer/i, en: /receiver/i }, spoken: { de: /Midas.*Hörer|Hörer.*Midas/i, en: /Midas.*receiver|receiver.*Midas/i } });

const TILES_REM = 2.25;
const TILES_ON_PHONE_REM = 1.5;
const ROUNDING_PX = 1;

const TRY_AGAIN = /^Erneut versuchen$/i;

const visit = paymentPage();
const VIEWS = [
  { what: "Beim Buchen", given: {}, reach: shownOrder },
];

function exhibit() {
  return [...document.querySelectorAll('main [role="img"]')].find((picture) => isShown(picture) && /Midas/i.test(picture.getAttribute("aria-label") ?? "")) ?? null;
}

function sign() {
  const saysAll = (element) => /König Midas|King Midas/i.test(element.innerText) && /vergoldet|gilded/i.test(element.innerText);
  const holders = [...document.querySelectorAll("main *")].filter((element) => element instanceof HTMLElement && isShown(element) && saysAll(element));
  return holders.at(-1) ?? null;
}

function drawnShapes() {
  const shapes = [...exhibit().querySelectorAll("path, rect, circle, ellipse, polygon, line")];
  return shapes.filter((shape) => !shape.closest("defs") && isShown(shape)).map((shape) => shape.getBoundingClientRect());
}

function textPlaces() {
  const places = [];
  for (const root of document.querySelectorAll("main, footer")) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const { parentElement: parent, data } = walker.currentNode;
      if (!data.trim() || !isShown(parent) || exhibit().contains(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      for (const box of range.getClientRects()) places.push({ text: data.trim(), box, isOnSign: Boolean(sign()?.contains(parent)) });
    }
  }
  return places;
}

function overlap(one, other) {
  return Math.min(one.right, other.right) - Math.max(one.left, other.left) > 1 && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 1;
}

function textsUnderSign() {
  const plate = sign()?.getBoundingClientRect();
  return textPlaces().filter(({ box, isOnSign }) => plate && !isOnSign && overlap(plate, box)).map(({ text }) => text);
}

function textsUnderDrawing() {
  const shapes = drawnShapes();
  if (shapes.length === 0) throw new Error("Von Midas ist nichts gezeichnet, der Test misst nichts");
  return textPlaces().filter(({ box }) => shapes.some((shape) => overlap(shape, box))).map(({ text }) => text);
}

function places() {
  const edges = (element) => element && element.getBoundingClientRect().toJSON();
  const others = textPlaces().filter(({ box, isOnSign }) => !isOnSign && box.width > 0);
  const inFooter = document.querySelector("footer").getBoundingClientRect().top;
  const amounts = others.filter(({ text, box }) => /€/.test(text) && box.right <= exhibit().getBoundingClientRect().right);
  const formTop = Math.min(...inScope("h2").map((heading) => heading.getBoundingClientRect().top));
  return {
    picture: edges(exhibit()),
    sign: edges(sign()),
    formTop,
    orderRight: Math.max(...amounts.filter(({ box }) => box.bottom <= formTop).map(({ box }) => box.right)),
    lowestAmount: Math.max(...amounts.map(({ box }) => box.bottom)),
    lowestText: Math.max(...others.filter(({ box }) => box.top < inFooter).map(({ box }) => box.bottom)),
    footerTop: inFooter,
    rightColumn: Math.min(...inScope("h2").map((heading) => heading.getBoundingClientRect().left)),
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
  };
}

function catchesClicks() {
  const { left, top, width, height } = exhibit().getBoundingClientRect();
  const STEPS = 10;
  const shares = Array.from({ length: STEPS - 1 }, (none, index) => (index + 1) / STEPS);
  const spots = shares.flatMap((across) => shares.map((down) => document.elementFromPoint(left + width * across, top + height * down)));
  return spots.some((hit) => exhibit().contains(hit) || sign().contains(hit));
}

function onColumn() {
  return [...exhibit().querySelectorAll("[data-stueck]")].filter(isShown).map((piece) => piece.dataset.stueck);
}

const inExhibit = (call) => inPage(call, { scope: "main", functions: [exhibit, sign, drawnShapes, textPlaces, overlap, textsUnderSign, textsUnderDrawing, places, catchesClicks, onColumn] });
const signText = inExhibit("sign() && shownText(sign())");

async function exhibitThere(tab) {
  await tab.settle();
  assert.equal(await tab.evaluate(inExhibit("exhibit() !== null")), true, "Midas steht nicht da: kein sichtbares Bild mit einer Beschreibung, die ihn nennt");
}

async function signThere(tab) {
  await tab.settle();
  assert.ok(await tab.evaluate(signText), "Bei Midas ist kein Schild zu sehen");
}

async function assertNoSign(tab, where) {
  await tab.settle();
  assert.equal(await tab.evaluate(signText), null, `${where}: Das scherzhafte Schild steht da`);
  assert.doesNotMatch((await tab.evaluate(SHOWN)).text, /vergoldet|gilded|Leihgabe|On loan/i, `${where}: Ein Teil des Schilds steht da`);
}

async function assertExhibited(tab, { drawing, sign: wording, spoken }, { lang = "de", where }) {
  await tab.settle();
  await exhibitThere(tab);
  assert.deepEqual(await tab.evaluate(inExhibit("onColumn()")), drawing, `${where}: Auf der Säule liegt das falsche Stück`);
  assert.match((await tab.evaluate(signText)) ?? "(kein Schild)", wording[lang], `${where}: Das Schild passt nicht zum Stück`);
  const images = (await tab.readAloud(`document.querySelector("main")`)).filter(({ role, name }) => /^(?:image|img)$/.test(role) && name);
  assert.equal(images.length, 1, `${where}: Vorgelesen wird nicht genau eine Bildbeschreibung (${JSON.stringify(images)})`);
  assert.match(images[0].name, spoken[lang], `${where}: Die Bildbeschreibung passt nicht zum Stück`);
}

describe("/app/bezahlen: Midas steht da und stört nicht", { skip: SKIP }, () => {
  for (const { what, given, reach } of VIEWS) {
    for (const size of SIDE_BY_SIDE) {
      test(`${what}, ${nameOfSize(size)}: Er steht links unter den Beträgen, ganz im Fenster, verdeckt keinen Text und nimmt keine Klicks an`, async () => {
        for (const browserLanguage of Object.values(LANGUAGES)) {
          await visit({ ...given, size, browserLanguage }, async ({ tab }) => {
            await reach(tab);
            await exhibitThere(tab);
            await signThere(tab);
            const seen = await tab.evaluate(inExhibit("places()"));
            const { picture, sign: plate, lowestAmount, rightColumn, footerTop, rem } = seen;
            assert.ok(picture.right <= rightColumn, `Er ragt in die rechte Spalte: ${JSON.stringify(seen)}`);
            assert.ok(picture.bottom <= size.height + ROUNDING_PX && picture.bottom > lowestAmount, `Er steht nicht unten im Fenster: ${JSON.stringify(seen)}`);
            assert.ok(plate.top >= lowestAmount && plate.bottom <= size.height, `Das Schild steht nicht unter den Beträgen im Fenster: ${JSON.stringify(seen)}`);
            assert.ok(footerTop - picture.bottom <= TILES_REM * rem + ROUNDING_PX, `Zwischen Midas und dem Fuß liegt mehr als ein Fliesenband: ${JSON.stringify(seen)}`);
            assert.deepEqual(await tab.evaluate(inExhibit("textsUnderDrawing()")), [], "Midas liegt auf diesen Texten");
            assert.equal(await tab.evaluate(inExhibit("catchesClicks()")), false, "Midas oder sein Schild fängt Klicks ab");
          });
        }
      });
    }

    test(`${what}, niedrig gezogenes Fenster: Weder Midas noch sein Schild liegt auf der Bestellkarte, eher fehlen sie`, async () => {
      for (const browserLanguage of Object.values(LANGUAGES)) {
        await visit({ ...given, browserLanguage }, async ({ tab }) => {
          await reach(tab);
          await exhibitThere(tab);
          const covered = [];
          for (const size of LOW_WINDOWS) {
            await tab.resize(size);
            const texts = await tab.evaluate(inExhibit("exhibit() ? [...textsUnderDrawing(), ...textsUnderSign()] : []"));
            if (texts.length > 0) covered.push(`${nameOfSize(size)}: ${texts.join(", ")}`);
          }
          assert.deepEqual(covered, [], `Diese Texte sind verdeckt (${browserLanguage})`);
        });
      }
    });

    for (const size of IN_BAND) {
      test(`${what}, ${nameOfSize(size)}: Er steht oben im Band rechts neben den Beträgen und über dem Formular, sein Schild liegt als Streifen unter ihm, er verdeckt keinen Text und nimmt keine Klicks an`, async () => {
        for (const browserLanguage of Object.values(LANGUAGES)) {
          await visit({ ...given, size, browserLanguage }, async ({ tab }) => {
            await reach(tab);
            await exhibitThere(tab);
            await signThere(tab);
            const seen = await tab.evaluate(inExhibit("places()"));
            const { picture, sign: plate, formTop, orderRight } = seen;
            assert.ok(picture.top >= 0 && picture.bottom <= formTop, `Er steht nicht ganz über dem Formular: ${JSON.stringify(seen)}`);
            assert.ok(picture.right > orderRight && picture.right <= size.width + ROUNDING_PX, `Er steht nicht rechts neben den Beträgen im Fenster: ${JSON.stringify(seen)}`);
            assert.ok(plate.top >= picture.bottom - ROUNDING_PX && plate.bottom <= formTop, `Das Schild liegt nicht unter ihm über dem Formular: ${JSON.stringify(seen)}`);
            assert.deepEqual(await tab.evaluate(inExhibit("[...textsUnderDrawing(), ...textsUnderSign()]")), [], "Midas oder sein Schild liegt auf diesen Texten");
            assert.equal(await tab.evaluate(inExhibit("catchesClicks()")), false, "Midas oder sein Schild fängt Klicks ab");
          });
        }
      });
    }

    for (const size of STACKED) {
      test(`${what}, ${nameOfSize(size)}: Er ist der letzte Abschnitt vor dem Fuß, ganz zu sehen, und verdeckt keinen Text, auch nicht sein Schild`, async () => {
        for (const browserLanguage of Object.values(LANGUAGES)) {
          await visit({ ...given, size, browserLanguage }, async ({ tab }) => {
            await reach(tab);
            await exhibitThere(tab);
            await signThere(tab);
            const seen = await tab.evaluate(inExhibit("places()"));
            const { picture, sign: plate, lowestText, footerTop, rem } = seen;
            assert.ok(Math.min(picture.top, plate.top) >= lowestText, `Er steht nicht unter dem letzten Text der Seite: ${JSON.stringify(seen)}`);
            assert.ok(picture.bottom <= footerTop && plate.bottom <= footerTop, `Er steht nicht über dem Fuß: ${JSON.stringify(seen)}`);
            assert.ok(footerTop - picture.bottom <= TILES_ON_PHONE_REM * rem + ROUNDING_PX, `Zwischen Midas und dem Fuß liegt mehr als ein Fliesenband: ${JSON.stringify(seen)}`);
            assert.ok(picture.left >= -ROUNDING_PX && picture.right <= size.width + ROUNDING_PX, `Er ragt seitlich aus dem Fenster: ${JSON.stringify(seen)}`);
            assert.deepEqual(await tab.evaluate(inExhibit("textsUnderDrawing()")), [], "Midas liegt auf diesen Texten");
          });
        }
      });
    }

    for (const [lang, browserLanguage] of Object.entries(LANGUAGES)) {
      test(`${what} (${lang}): Auf der Säule liegt der Hörer, Schild und vorgelesene Beschreibung nennen ihn, am Rechner und am Handy`, async () => {
        for (const size of [DESKTOP, COMMON_PHONE]) {
          await visit({ ...given, size, browserLanguage }, async ({ tab }) => {
            await reach(tab);
            await assertExhibited(tab, RECEIVER, { lang, where: `${size.width} px` });
          });
        }
      });
    }
  }
});

describe("/app/bezahlen: Bei Störungen gibt es keinen Witz", { skip: SKIP }, () => {
  for (const { what, given } of [
    { what: "Buchen ist nicht möglich", given: { checkout: json(HTTP.forbidden, {}) } },
    { what: "Das Abo ist unklar", given: { subscription: json(HTTP.conflict, { error: "subscription_unclear" }) } },
    { what: "Bezahlt, aber das Konto gibt es schon", given: { search: "?sub=account_exists" } },
  ]) {
    test(`${what}: Es ist kein Schild zu sehen`, async () => {
      for (const size of [DESKTOP, COMMON_PHONE]) {
        await visit({ ...given, size }, async ({ tab }) => {
          await tab.until("Der nächste Schritt steht da", `(({ links }) => links.some(({ href }) => href.startsWith("mailto:") || /\\/kuendigen$|\\/auth\\/login/.test(href)))(${SHOWN})`);
          await assertNoSign(tab, `${size.width} px`);
        });
      }
    });
  }

  for (const { what, broken, repaired, reach } of [
    { what: "Der Stand des Abos lässt sich nicht laden", broken: { subscription: json(HTTP.serverError, {}) }, repaired: { subscription: WITHOUT_SUBSCRIPTION }, reach: shownOrder },
    { what: "Das Zahlungsfeld lädt nicht", broken: { checkout: json(HTTP.unavailable, {}) }, repaired: { checkout: checkoutReady() }, reach: shownOrder },
  ]) {
    test(`${what}: Das Schild fehlt, bis „Erneut versuchen“ geklappt hat`, async () => {
      await visit(broken, async ({ tab, answerWith }) => {
        await shownMessage(tab);
        await assertNoSign(tab, "Störung");
        answerWith(repaired);
        await tab.evaluate(`${visibleControl(TRY_AGAIN)}.click()`);
        await reach(tab);
        await signThere(tab);
      });
    });
  }
});

describe("/app/bezahlen: Fällt Midas aus, geht das Bezahlen trotzdem", { skip: SKIP }, () => {
  const REMOVE_MIDAS = `window.__midasEntfernt = 0;
  new MutationObserver(() => {
    for (const picture of document.querySelectorAll('main [role="img"]')) {
      picture.remove();
      window.__midasEntfernt += 1;
    }
  }).observe(document, { childList: true, subtree: true });`;
  const withoutMidas = { beforeScripts: [REMOVE_MIDAS] };
  const assertRemoved = async (tab) => assert.equal(await tab.evaluate("window.__midasEntfernt"), 1, "Midas war gar nicht auf der Seite, der Test misst nichts");

  test("Sein Skript findet das Bild nicht: Der Kauf wird bei Stripe bestätigt", async () => {
    await visit(withoutMidas, async ({ tab }) => {
      await shownOrder(tab);
      await assertRemoved(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await buy(tab);
      assert.equal((await confirmedPurchases(tab)).length, 1);
    });
  });
});
