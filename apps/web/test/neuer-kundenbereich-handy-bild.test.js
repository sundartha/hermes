import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { pictureOfArea } from "./lesbarkeit.js";
import { SHEET, WINDOW_OPEN, inPage } from "./neuer-kundenbereich-blatt.js";
import { SKIP, account, openPage, startAccountSite, stopAccountSite, withTab } from "./neuer-kundenbereich-im-browser.js";

const IPHONE_UPRIGHT = Object.freeze({ width: 402, height: 714 });
const TITLE = "Deine eigene Nummer";
const TOLERANCE_PX = 1;
const BESIDE_ALL_CONTENT_PX = 10;
const DARK_BELOW = 128;

const OPENER = `shownButton("Verbinden", { scope: shownCard() ?? document.createElement("aside") })`;
const TITLE_BOX = inPage(`boxOf([...document.querySelectorAll("dialog[open] h3")].find((title) => isShown(title) && oneLine(title.textContent) === ${JSON.stringify(TITLE)}))`);

async function withPhoneWindow(check) {
  await withTab({ size: IPHONE_UPRIGHT, reply: ({ language }) => account({ language, handyFenster: null }) }, async (tab) => {
    await openPage(tab);
    await tab.until("In der Karte steht der Knopf „Verbinden“", inPage(`Boolean(${OPENER})`));
    await tab.evaluate(inPage(`${OPENER}.click()`));
    await tab.until("Das Fenster „Dein Handy“ ist offen", WINDOW_OPEN);
    await tab.settle();
    await check(tab);
  });
}

async function darkPictureIn(tab, sheet) {
  const top = Math.ceil(sheet.top);
  const area = { left: Math.round(sheet.left) + BESIDE_ALL_CONTENT_PX, top, width: 1, height: Math.floor(sheet.bottom) - top };
  const { pixels } = await pictureOfArea(tab, area);
  const isDark = ([red, green, blue]) => Math.max(red, green, blue) < DARK_BELOW;
  assert.ok(pixels.some(isDark), "Am linken Rand des Fensters ist kein dunkles Bild zu sehen");
  return { top: top + pixels.findIndex(isDark), bottom: top + pixels.findLastIndex(isDark) + 1 };
}

function assertAbout(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= TOLERANCE_PX, `${message} (erwartet ${expected} px, tatsächlich ${actual} px, erlaubt ist ${TOLERANCE_PX} px Abweichung)`);
}

describe("Neuer Kundenbereich /app: das Bild im Fenster „Dein Handy“", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  test("Auf dem hochkant gehaltenen iPhone steht das Bild über der Überschrift und das Fenster endet am unteren Bildschirmrand, mit dem Handy im Bild", async () => {
    await withPhoneWindow(async (tab) => {
      const sheet = await tab.evaluate(SHEET);
      const picture = await darkPictureIn(tab, sheet);
      const title = await tab.evaluate(TITLE_BOX);
      assertAbout(sheet.bottom, IPHONE_UPRIGHT.height, "Das Fenster endet nicht am unteren Bildschirmrand");
      assert.ok(picture.bottom <= title.top, `Das Bild endet bei ${picture.bottom} px, die Überschrift beginnt schon bei ${title.top} px`);
    });
  });
});
