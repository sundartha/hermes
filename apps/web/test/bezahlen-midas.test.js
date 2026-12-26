import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CANCELLED,
  DESKTOP,
  DONE,
  EMAIL,
  HTTP,
  NAME,
  PAID_INVOICES,
  PAYMENT_OPEN,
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
  runningSubscription,
  shownManagement,
  shownMessage,
  shownOrder,
  visibleControl,
} from "./bezahlseite.js";
import { tooSmall } from "./lesbarkeit.js";
import { account } from "./neuer-kundenbereich-im-browser.js";
import { isShown } from "./neue-seite-im-browser.js";
import { assertReadable, inPage, inScope } from "./startseite-im-browser.js";
import { failPaymentField } from "./stripe-attrappe.js";

const SMALL_DESKTOP = Object.freeze({ width: 1001, height: 640 });
const WIDEST_STACKED = Object.freeze({ width: 1000, height: 800 });
const COMMON_PHONE = Object.freeze({ width: 390, height: 844 });
const SIDE_BY_SIDE = Object.freeze([DESKTOP, SMALL_DESKTOP]);
const STACKED = Object.freeze([WIDEST_STACKED, COMMON_PHONE, PHONE]);
const LOW_WINDOWS = Object.freeze([{ width: 1100, height: 360 }, { width: 1100, height: 400 }, { width: 1100, height: 440 }, { width: 1280, height: 480 }, { width: 1920, height: 400 }]);
const LANGUAGES = Object.freeze({ de: "de-DE", en: "en-US" });
const nameOfSize = ({ width, height }) => `${width} × ${height}`;

const RECEIVER = Object.freeze({ drawing: ["hoerer"], sign: { de: /Hörer/i, en: /receiver/i }, spoken: { de: /Midas.*Hörer|Hörer.*Midas/i, en: /Midas.*receiver|receiver.*Midas/i } });
const CARD = Object.freeze({ drawing: ["karte"], sign: { de: /Karte/i, en: /card/i }, spoken: { de: /Midas.*karte|karte.*Midas/i, en: /Midas.*card|card.*Midas/i } });
const INVOICE = Object.freeze({ drawing: ["rolle"], sign: { de: /Rechnung/i, en: /invoice/i }, spoken: { de: /Midas.*Rechnung|Rechnung.*Midas/i, en: /Midas.*invoice|invoice.*Midas/i } });

const TILES_REM = 2.25;
const TILES_ON_PHONE_REM = 1.5;
const ROUNDING_PX = 1;
const LONGER_THAN_THE_WAY_BACK_MS = 2600;

const CHANGE = Object.freeze({ de: /^Ändern$/i, en: /^Change$/i });
const CHANGE_IN_BOX = Object.freeze({ de: /^Zahlungsmittel ändern$/i, en: /^Change payment method$/i });
const ANY_PDF = /^PDF$/;
const SAVE = /^Zahlungsmittel speichern$/i;
const ABORT = /^Abbrechen$/i;
const OPEN_CANCEL = /^Verträge hier kündigen$/i;
const CANCEL_NOW = /^Jetzt kündigen$/i;

const TRY_AGAIN = /^Erneut versuchen$/i;
const MOST_TRIES = 100;
const cancelAreaOpen = (tab) => tab.until("Der Kündigungsbereich ist offen", `Boolean(${visibleControl(CANCEL_NOW)})`);

const visit = paymentPage("bezahlen-midas-");
const managed = (subscription) => ({
  subscription: runningSubscription({ invoices: PAID_INVOICES, ...subscription }),
  state: (language) => json(HTTP.ok, JSON.parse(account({ language }).body)),
  setup: json(HTTP.ok, { clientSecret: "seti_attrappe_secret_attrappe" }),
});
const VIEWS = [
  { what: "Beim Buchen", given: {}, reach: shownOrder },
  { what: "In „Dein Abo“", given: managed(), reach: shownManagement },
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
  return {
    picture: edges(exhibit()),
    sign: edges(sign()),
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

describe("/neu/app/bezahlen: Midas steht da und stört nicht", { skip: SKIP }, () => {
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

const focusOn = (pattern) => `${visibleControl(pattern)}.focus()`;
const clickWithoutFocus = (pattern) => `(() => {
  addEventListener("click", (event) => { if (event.target.closest("a")) event.preventDefault(); }, true);
  ${visibleControl(pattern)}.click();
})()`;

describe("/neu/app/bezahlen: In „Dein Abo“ liegt auf der Säule, worum es gerade geht", { skip: SKIP }, () => {
  const OCCASIONS = [
    { what: "„Ändern“ in der Liste", control: CHANGE, piece: CARD },
    { what: "„Zahlungsmittel ändern“ im Kasten zur offenen Zahlung", given: managed(PAYMENT_OPEN), control: CHANGE_IN_BOX, piece: CARD },
    { what: "PDF einer Rechnung", control: { de: ANY_PDF, en: ANY_PDF }, piece: INVOICE },
  ];

  for (const { what, given = managed(), control, piece } of OCCASIONS) {
    for (const [lang, browserLanguage] of Object.entries(LANGUAGES)) {
      test(`${what} (${lang}): Mit Tastatur und mit Klick passen Stück, Schild und Beschreibung, alles bleibt lesbar`, async () => {
        for (const size of SIDE_BY_SIDE) {
          for (const [way, use] of Object.entries({ Tastatur: focusOn, Klick: clickWithoutFocus })) {
            await visit({ ...given, size, browserLanguage }, async ({ tab }) => {
              const where = `${way}, ${size.width} px`;
              await shownManagement(tab);
              await tab.evaluate(use(control[lang]));
              await assertExhibited(tab, piece, { lang, where });
              assert.deepEqual(await tab.evaluate(inExhibit("textsUnderDrawing()")), [], `${where}: Midas liegt auf diesen Texten`);
              const seen = await tab.evaluate(inExhibit("whatIsShown()"));
              assertReadable(seen, where);
              assert.deepEqual(tooSmall(seen.texts), [], `${where}: Diese Texte sind zu klein`);
            });
          }
        }
      });
    }

    test(`${what}: Bis 1000 px Breite bleibt der Hörer mit seinem Schild`, async () => {
      for (const size of [WIDEST_STACKED, COMMON_PHONE]) {
        for (const use of [focusOn, clickWithoutFocus]) {
          await visit({ ...given, size }, async ({ tab }) => {
            await shownManagement(tab);
            await tab.evaluate(use(control.de));
            await assertExhibited(tab, RECEIVER, { where: `${size.width} px` });
          });
        }
      }
    });
  }

  test("Solange das Feld für das neue Zahlungsmittel offen ist, bleibt die Karte liegen, nach dem Abbrechen und Verlassen liegt wieder der Hörer da", async () => {
    await visit(managed(), async ({ tab }) => {
      await shownManagement(tab);
      await tab.evaluate(focusOn(CHANGE.de));
      await tab.press("Enter");
      await tab.until("Das Zahlungsfeld und der Knopf zum Speichern stehen da", `${SHOWN}.paymentFields === 1 && ${visibleControl(SAVE)}?.disabled === false`);
      await tab.press("Tab");
      await new Promise((resolve) => setTimeout(resolve, LONGER_THAN_THE_WAY_BACK_MS));
      await assertExhibited(tab, CARD, { where: "Das Feld ist offen" });
      await tab.evaluate(`${visibleControl(ABORT)}.click()`);
      await tab.evaluate("document.activeElement.blur()");
      await tab.until("Der Hörer liegt wieder auf der Säule", inExhibit(`onColumn().join() === "hoerer"`));
      await assertExhibited(tab, RECEIVER, { where: "Nach dem Verlassen" });
    });
  });

  test("Schließt eine Störung das Feld für das neue Zahlungsmittel, nachdem man es längst verlassen hat, liegt wieder der Hörer da", async () => {
    await visit(managed(), async ({ tab }) => {
      await shownManagement(tab);
      await tab.evaluate(`${visibleControl(CHANGE.de)}.click()`);
      await tab.until("Das Zahlungsfeld steht da", `${SHOWN}.paymentFields === 1`);
      await tab.clickOn("Überschrift der Bestellkarte", `document.querySelector("main h1")`);
      await new Promise((resolve) => setTimeout(resolve, LONGER_THAN_THE_WAY_BACK_MS));
      assert.deepEqual(await tab.evaluate(inExhibit("onColumn()")), CARD.drawing, "Bei offenem Feld liegt die Karte nicht da, der Test misst nichts");
      await failPaymentField(tab);
      await tab.until("Das Zahlungsfeld ist zu", `${SHOWN}.paymentFields === 0`);
      await tab.until("Der Hörer liegt wieder auf der Säule", inExhibit(`onColumn().join() === "hoerer"`));
    });
  });

  test("Bei abgeschalteten Bewegungen wechseln Stück und Schild ohne Animation", async () => {
    await visit({ ...managed(), reducedMotion: true }, async ({ tab }) => {
      await shownManagement(tab);
      await tab.evaluate(focusOn(ANY_PDF));
      await assertExhibited(tab, INVOICE, { where: "PDF" });
      await tab.evaluate(focusOn(CHANGE.de));
      await assertExhibited(tab, CARD, { where: "Ändern" });
      assert.deepEqual(await tab.motions(), [], "Trotz abgeschalteter Bewegungen läuft eine Animation");
    });
  });
});

describe("/neu/app/bezahlen: Beim Kündigen und bei Störungen gibt es keinen Witz", { skip: SKIP }, () => {
  for (const size of [DESKTOP, COMMON_PHONE]) {
    test(`${size.width} px breit: Mit „Verträge hier kündigen“ verschwindet das Schild und kommt auch nicht wieder, wenn man einen anderen Knopf benutzt`, async () => {
      await visit({ ...managed(), size }, async ({ tab }) => {
        await shownManagement(tab);
        await signThere(tab);
        await tab.evaluate(`${visibleControl(OPEN_CANCEL)}.click()`);
        await cancelAreaOpen(tab);
        await assertNoSign(tab, "Der Kündigungsbereich ist offen");
        await tab.evaluate(focusOn(ANY_PDF));
        await assertNoSign(tab, "Kündigungsbereich offen, Fokus auf einer Rechnung");
        await tab.evaluate(`${visibleControl(CHANGE.de)}.click()`);
        await assertNoSign(tab, "Kündigungsbereich offen, Zahlungsmittel ändern angeklickt");
        await tab.evaluate("document.activeElement.blur()");
        await new Promise((resolve) => setTimeout(resolve, LONGER_THAN_THE_WAY_BACK_MS));
        await assertNoSign(tab, "Kündigungsbereich offen, kein Knopf mehr benutzt");
      });
    });
  }

  test("Nach gespeicherter Kündigung steht neben der Bestätigung kein Schild", async () => {
    let subscription = managed().subscription;
    const cancel = () => {
      subscription = managed(CANCELLED).subscription;
      return DONE;
    };
    await visit({ ...managed(), subscription: () => subscription, cancel }, async ({ tab, cancelRequests }) => {
      await shownManagement(tab);
      await signThere(tab);
      await tab.evaluate(`${visibleControl(OPEN_CANCEL)}.click()`);
      await cancelAreaOpen(tab);
      await tab.evaluate(`${visibleControl(CANCEL_NOW)}.click()`);
      await tab.until("Die Bestätigung steht da, der Kündigungsbereich ist zu", `${SHOWN}.messages.length > 0 && !${visibleControl(CANCEL_NOW)}`);
      assert.equal(cancelRequests.length, 1);
      await assertNoSign(tab, "Die Kündigung ist gespeichert");
    });
  });

  test("Wer über #kuendigen kommt, sieht das Schild nie, auch nicht beim Laden", async () => {
    await visit({ search: "#kuendigen", subscription: null }, async ({ tab }) => {
      await shownMessage(tab);
      const held = tab.hold(/\/billing\/subscription$/);
      await tab.reload();
      await tab.until("Die Seite lädt den Stand des Abos", `${SHOWN}.messages.length > 0`);
      assert.equal(held.count(), 1, "Die Seite wartet nicht auf den Server, der Test misst nichts");
      await assertNoSign(tab, "Beim Laden");
      held.release();
    });
    await visit({ ...managed(), search: "#kuendigen" }, async ({ tab }) => {
      await cancelAreaOpen(tab);
      await assertNoSign(tab, "Kündigungsbereich");
    });
  });

  for (const { what, given } of [
    { what: "Kündigen ohne Anmeldung", given: { search: "#kuendigen" } },
    { what: "Kündigen ohne laufendes Abo", given: { search: "#kuendigen", subscription: WITHOUT_SUBSCRIPTION } },
    { what: "Buchen ist nicht möglich", given: { checkout: json(HTTP.forbidden, {}) } },
    { what: "Das Abo ist unklar", given: { subscription: json(HTTP.conflict, { error: "subscription_unclear" }) } },
    { what: "Bezahlt, aber das Konto gibt es schon", given: { search: "?sub=account_exists" } },
    { what: "Die Zahlung wird geprüft", given: { search: "?card=error" } },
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
    { what: "Der Stand des Abos lässt sich nicht laden", broken: { subscription: json(HTTP.serverError, {}) }, repaired: managed(), reach: shownManagement },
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

describe("/neu/app/bezahlen: Fällt Midas aus, gehen Bezahlen und Kündigen trotzdem", { skip: SKIP }, () => {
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

  test("Sein Skript findet das Bild nicht: Das Zahlungsfeld öffnet sich, und die Kündigung kommt beim Server an", async () => {
    await visit({ ...managed(), ...withoutMidas }, async ({ tab, cancelRequests }) => {
      await shownManagement(tab);
      await assertRemoved(tab);
      await tab.evaluate(`${visibleControl(CHANGE.de)}.click()`);
      await tab.until("Das Zahlungsfeld steht da", `${SHOWN}.paymentFields === 1`);
      await tab.evaluate(`${visibleControl(OPEN_CANCEL)}.click()`);
      await cancelAreaOpen(tab);
      await tab.evaluate(`${visibleControl(CANCEL_NOW)}.click()`);
      for (let tries = 0; cancelRequests.length === 0 && tries < MOST_TRIES; tries += 1) await tab.settle();
      assert.equal(cancelRequests.length, 1, "Die Kündigung kommt nicht beim Server an");
    });
  });
});
