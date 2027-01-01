import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { resizablePages } from "./gemeinsame-seite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS } from "./kontrast.js";
import { colorBytes, contrastBetween, pictureOfArea } from "./lesbarkeit.js";
import { inPage, wheelDownOver } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, DESKTOP, EMAIL, NUMBER_SHOWN, PHONE, SKIP, account, lookWhen, openAccountTab, openPage, startAccountSite, stopAccountSite, textIsShown,
} from "./neuer-kundenbereich-im-browser.js";

const SIGN_OUT = "Abmelden";
const MORE = "Ältere Anrufe";
const LAST_IN_CARD = "Mehr dazu";
const ADD_MINUTES = "Minuten dazubuchen";
const WITHDRAW = "Vertrag widerrufen";
const HALF_SCREEN = Object.freeze({ width: 900, height: 1043 });
const SMALL_LAPTOP = Object.freeze({ width: 1280, height: 720 });
const FULL_HD = Object.freeze({ width: 1920, height: 1080 });
const VERY_LOW_WINDOW = Object.freeze({ width: 1280, height: 640 });
const HALF = 0.5;
const CENTRED_WITHIN_PX = 3;
const FIRST_DAY = 28;
const PACKS = Object.freeze([{ id: "klein", minutes: 20, amountCents: 499, currency: "eur" }]);
const NAMES = Object.freeze(["Agrippa", "Brutus", "Cicero", "Drusus", "Ennius", "Fabius", "Galba", "Horaz", "Julia", "Livia", "Nerva", "Ovid"]);
const TWELVE = Object.freeze(NAMES.map((name, index) => ({
  ...CALL,
  id: `call_${name}`,
  recipientName: name,
  startedAt: `2026-12-${FIRST_DAY - index}T10:00:00+01:00`,
  answeredAt: `2026-12-${FIRST_DAY - index}T10:00:05+01:00`,
  endedAt: `2026-12-${FIRST_DAY - index}T10:03:05+01:00`,
})));
const fullAccount = ({ language }) => account({ language, calls: TWELVE, privateNumber: "+491701234567", minutePacks: { packs: PACKS } });

const row = (name) => `callRow(${JSON.stringify(name)})`;
const rowBox = (name) => inPage(`boxOf(${row(name)})`);
const inFullView = (element) => inPage(`(() => {
  const element = ${element};
  const { left, right, top, bottom } = element.getBoundingClientRect();
  const lowestPoint = document.elementFromPoint((left + right) / 2, bottom - 1);
  return top >= 0 && bottom <= innerHeight && element.contains(lowestPoint);
})()`);
const cardButton = (name) => `shownButton(${JSON.stringify(name)}, { scope: shownCard() })`;
const footerLink = (name) => `[...document.querySelectorAll("footer a[href]")].find((link) => oneLine(link.innerText) === ${JSON.stringify(name)})`;
const STANDING = inPage(`({
  signOut: boxOf(shownButton(${JSON.stringify(SIGN_OUT)})),
  email: boxOfText(${JSON.stringify(EMAIL)}),
  number: boxOfText(${JSON.stringify(NUMBER_SHOWN)}),
  withdraw: boxOf(${footerLink(WITHDRAW)}),
})`);
const CARD_TOP = inPage("boxOf(shownCard()).top");
const PAGE_OVERFLOW = "document.documentElement.scrollHeight - innerHeight";
const writingWithoutLetters = (text) => inPage(`(() => {
  const holder = [...document.querySelectorAll("header *")].find((element) => isShown(element) && !element.children.length && oneLine(element.innerText) === ${JSON.stringify(text)});
  const range = document.createRange();
  range.selectNodeContents(holder);
  const { left, top, width, height } = range.getBoundingClientRect();
  const color = (${colorBytes})(getComputedStyle(holder).color);
  Object.assign(holder.style, { transition: "none", color: "transparent" });
  return { color, area: { left: Math.ceil(left), top: Math.ceil(top), width: Math.floor(width), height: Math.floor(height) } };
})()`);
const FOOTER_LINES = inPage(`(() => {
  const parts = [...document.querySelectorAll("footer a[href], footer button")].filter(isShown).map((part) => ({ text: oneLine(part.innerText), ...boxOf(part) }));
  const lines = [];
  for (const part of parts) {
    const middle = (part.top + part.bottom) / 2;
    const line = lines.find((one) => middle > one.top && middle < one.bottom);
    if (line) Object.assign(line, { left: Math.min(line.left, part.left), right: Math.max(line.right, part.right), texts: [...line.texts, part.text] });
    else lines.push({ top: part.top, bottom: part.bottom, left: part.left, right: part.right, texts: [part.text] });
  }
  return lines.map((line) => ({ texts: line.texts.join(" "), middle: (line.left + line.right) / 2 }));
})()`);

async function openFullAccount({ size, lang = "de" }) {
  const tab = await openAccountTab({ size, lang, reply: fullAccount });
  await openPage(tab);
  await lookWhen(tab, `Die Nummer steht als „${NUMBER_SHOWN}“ da`, textIsShown(NUMBER_SHOWN));
  return tab;
}

async function withFullAccount(view, check) {
  const tab = await openFullAccount(view);
  try {
    await check(tab);
  } finally {
    await tab.close();
  }
}

const { onResized, describePages } = resizablePages(openFullAccount);

describe("Neuer Kundenbereich /app: Am Rechner ist alles auf einen Blick zu sehen", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const size of [SMALL_LAPTOP, DESKTOP, FULL_HD]) {
    onResized(`${size.width} × ${size.height} px: Die Seite scrollt nicht. Die Karte bis „${LAST_IN_CARD}“ und der Fuß bis „${WITHDRAW}“ sind ganz zu sehen`, { lang: "de", size }, async (tab) => {
      assert.equal(await tab.evaluate(PAGE_OVERFLOW), 0, "Die Seite ist höher als das Fenster");
      for (const name of [ADD_MINUTES, LAST_IN_CARD]) assert.ok(await tab.evaluate(inFullView(cardButton(name))), `„${name}“ in der Karte ist nicht ganz zu sehen`);
      assert.ok(await tab.evaluate(inFullView(footerLink(WITHDRAW))), `„${WITHDRAW}“ im Fuß ist nicht ganz zu sehen`);
    });
  }

  test("1280 px: Alle zwölf Anrufe stehen in der Liste, ohne „Ältere Anrufe“. Beim Scrollen bewegt sich nur die Liste, Konto, Nummer und Fuß bleiben stehen", async () => {
    await withFullAccount({ size: DESKTOP }, async (tab) => {
      const first = await tab.evaluate(rowBox(NAMES[0]));
      const standing = await tab.evaluate(STANDING);
      assert.ok(await tab.evaluate(inPage(`Boolean(${row(NAMES.at(-1))}) && !${row(MORE)}`)), "Der älteste Anruf fehlt, oder „Ältere Anrufe“ steht da");
      await wheelDownOver(tab, first);
      await tab.until("Die Liste der Anrufe hat sich bewegt", inPage(`${row(NAMES[0])}.getBoundingClientRect().top < ${first.top}`));
      assert.deepEqual(await tab.evaluate(STANDING), standing);
      assert.equal(await tab.evaluate("scrollY"), 0, "Die ganze Seite hat sich bewegt");
    });
  });

  onResized("1280 px: E-Mail und „Abmelden“ stehen über der Karte, nicht auf ihr", { lang: "de", size: DESKTOP }, async (tab) => {
    const { signOut, email } = await tab.evaluate(STANDING);
    const cardTop = await tab.evaluate(CARD_TOP);
    assert.ok(signOut.bottom <= cardTop, `„${SIGN_OUT}“ reicht bis ${signOut.bottom} px, die Karte beginnt bei ${cardTop} px`);
    assert.ok(email.bottom <= cardTop, `Die E-Mail reicht bis ${email.bottom} px, die Karte beginnt bei ${cardTop} px`);
  });

  test("1280 × 640 px: In einem sehr niedrigen Fenster scrollt die Seite, und das Konto scrollt mit, statt über der Karte zu liegen", async () => {
    await withFullAccount({ size: VERY_LOW_WINDOW }, async (tab) => {
      const { signOut, number } = await tab.evaluate(STANDING);
      await wheelDownOver(tab, number);
      await tab.until("Die Seite hat sich bewegt", "scrollY > 0");
      const moved = await tab.evaluate(STANDING);
      assert.equal(moved.signOut.top - signOut.top, moved.number.top - number.top, `„${SIGN_OUT}“ und die Nummer haben sich verschieden weit bewegt`);
    });
  });

  for (const size of [SMALL_LAPTOP, FULL_HD]) {
    for (const text of [EMAIL, SIGN_OUT]) {
      onResized(`${size.width} × ${size.height} px: „${text}“ steht oben rechts über den Zetteln auf der dunkelroten Wand und hebt sich an jeder Stelle mit mindestens ${AA_NORMAL_TEXT}:1 vom Grund ab`, { situation: `Farbe der Schrift bei ${size.width} px`, lang: "de", size }, async (tab) => {
        const { color, area } = await tab.evaluate(writingWithoutLetters(text));
        const { pixels } = await pictureOfArea(tab, area);
        const weakest = Math.min(...pixels.map((ground) => contrastBetween(color, ground)));
        assert.ok(pixels.length > 0 && weakest >= AA_NORMAL_TEXT, `Schwächste Stelle unter der Schrift: ${weakest.toFixed(RATIO_DECIMALS)}:1`);
      });
    }
  }

  for (const [lang, size] of [["de", PHONE], ["en", PHONE], ["de", HALF_SCREEN], ["en", HALF_SCREEN], ["de", DESKTOP], ["en", DESKTOP]]) {
    onResized(`Fuß (${lang}, ${size.width} px): Jede Zeile steht mittig im schwarzen Balken`, { size, lang }, async (tab) => {
      const lines = await tab.evaluate(FOOTER_LINES);
      const offCentre = lines.filter((line) => Math.abs(line.middle - size.width * HALF) > CENTRED_WITHIN_PX);
      assert.deepEqual(offCentre, [], `Mitte des Fensters bei ${size.width * HALF} px`);
    });
  }

  describePages();
});
