import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { pictureOfArea } from "./lesbarkeit.js";
import { SHEET, WINDOW_OPEN, inPage } from "./neuer-kundenbereich-blatt.js";
import { SKIP, WAITING_FOR_CALL, account, openPage, startAccountSite, stopAccountSite, withTab } from "./neuer-kundenbereich-im-browser.js";

const IPAD_SIDEWAYS = Object.freeze({ width: 1180, height: 746 });
const IPAD_UPRIGHT = Object.freeze({ width: 820, height: 1106 });
const COMPUTER = Object.freeze({ width: 1440, height: 900 });
const IPHONE_UPRIGHT = Object.freeze({ width: 402, height: 714 });
const PHONE_ON_STAGE = Object.freeze({ shows: "mit dem Handy im Bild", handyFenster: null });
const QR_ON_STAGE = Object.freeze({ shows: "mit dem QR-Code im Bild", handyFenster: WAITING_FOR_CALL });
const STAGES = [PHONE_ON_STAGE, QR_ON_STAGE];
const ON_IPAD = [IPAD_SIDEWAYS, IPAD_UPRIGHT].flatMap((size) => STAGES.map((stage) => ({ size, ...stage })));

const TITLE = "Deine eigene Nummer";
const CONNECT = "Mein Handy verbinden";
const SMALL_SAFE_AREA_PX = 20;
const LARGE_SAFE_AREA_PX = 34;
const SAFE_AREAS_BELOW = [SMALL_SAFE_AREA_PX, LARGE_SAFE_AREA_PX];
const FREE_BELOW_BUTTON_PX = 30;
const TOLERANCE_PX = 1;
const BESIDE_ALL_CONTENT_PX = 10;
const DARK_BELOW = 128;

const OPENER = `shownButton("Verbinden", { scope: shownCard() ?? document.createElement("aside") })`;
const TITLE_BOX = inPage(`boxOf([...document.querySelectorAll("dialog[open] h3")].find((title) => isShown(title) && oneLine(title.textContent) === ${JSON.stringify(TITLE)}))`);
const DISTANCES_FROM_TOP = inPage(`(() => {
  const sheet = document.querySelector("dialog[open]");
  const { top } = sheet.getBoundingClientRect();
  return [...sheet.querySelectorAll("h3, button, ol > li")].filter(isShown).map((element, index) => ({
    what: index + 1 + ". " + (oneLine(element.textContent) || element.getAttribute("aria-label") || "Stufe im Bild"),
    px: element.getBoundingClientRect().top - top,
  }));
})()`);

const at = ({ width, height }) => `Bei ${width} × ${height} px`;
const setSafeAreaBelow = (tab, bottom) => tab.cdp("Emulation.setSafeAreaInsetsOverride", { insets: { bottom } });

async function withPhoneWindow({ size, handyFenster, safeAreaBelow = 0 }, check) {
  await withTab({ size, reply: ({ language }) => account({ language, handyFenster }) }, async (tab) => {
    await setSafeAreaBelow(tab, safeAreaBelow);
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

async function assertPictureReachesBottom(tab) {
  const sheet = await tab.evaluate(SHEET);
  const picture = await darkPictureIn(tab, sheet);
  assertAbout(picture.bottom, sheet.bottom, "Das dunkle Bild endet nicht am unteren Rand des Fensters, sondern lässt dort einen hellen Streifen");
}

function assertAbout(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= TOLERANCE_PX, `${message} (erwartet ${expected} px, tatsächlich ${actual} px, erlaubt ist ${TOLERANCE_PX} px Abweichung)`);
}

describe("Neuer Kundenbereich /app: das Bild im Fenster „Dein Handy“", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const safeAreaBelow of [0, ...SAFE_AREAS_BELOW]) {
    for (const { size, shows, handyFenster } of ON_IPAD) {
      test(`${at(size)} und ${safeAreaBelow} px sicherem Bereich unten reicht das Bild bis zum unteren Rand des Fensters, ${shows}`, async () => {
        await withPhoneWindow({ size, handyFenster, safeAreaBelow }, assertPictureReachesBottom);
      });
    }
  }

  for (const { size, shows, handyFenster } of ON_IPAD) {
    test(`${at(size)} stehen Überschrift, Knöpfe und Stufen mit und ohne sicheren Bereich an derselben Stelle, ${shows}`, async () => {
      await withPhoneWindow({ size, handyFenster }, async (tab) => {
        const without = await tab.evaluate(DISTANCES_FROM_TOP);
        for (const safeAreaBelow of SAFE_AREAS_BELOW) {
          await setSafeAreaBelow(tab, safeAreaBelow);
          await tab.settle();
          const withArea = await tab.evaluate(DISTANCES_FROM_TOP);
          assert.deepEqual(withArea.map(({ what }) => what), without.map(({ what }) => what), "Im Fenster steht mit sicherem Bereich etwas anderes");
          withArea.forEach(({ what, px }, index) => assertAbout(px, without[index].px, `Bei ${safeAreaBelow} px sicherem Bereich ist „${what}“ verrutscht, gemessen ab der Oberkante des Fensters`));
        }
      });
    });
  }

  for (const { shows, handyFenster, height } of [{ ...PHONE_ON_STAGE, height: 425 }, { ...QR_ON_STAGE, height: 475 }]) {
    test(`Am Rechner ist das Fenster ${height} px hoch und das Bild reicht bis zum unteren Rand, ${shows}`, async () => {
      await withPhoneWindow({ size: COMPUTER, handyFenster }, async (tab) => {
        assertAbout((await tab.evaluate(SHEET)).height, height, "Das Fenster hat eine andere Höhe");
        await assertPictureReachesBottom(tab);
      });
    });
  }

  for (const { shows, handyFenster } of STAGES) {
    test(`Auf dem hochkant gehaltenen iPhone steht das Bild über der Überschrift und das Fenster endet am unteren Bildschirmrand, ${shows}`, async () => {
      await withPhoneWindow({ size: IPHONE_UPRIGHT, handyFenster }, async (tab) => {
        const sheet = await tab.evaluate(SHEET);
        const picture = await darkPictureIn(tab, sheet);
        const title = await tab.evaluate(TITLE_BOX);
        assertAbout(sheet.bottom, IPHONE_UPRIGHT.height, "Das Fenster endet nicht am unteren Bildschirmrand");
        assert.ok(picture.bottom <= title.top, `Das Bild endet bei ${picture.bottom} px, die Überschrift beginnt schon bei ${title.top} px`);
      });
    });
  }

  test(`Auf dem hochkant gehaltenen iPhone bleiben unter dem Knopf „${CONNECT}“ ${FREE_BELOW_BUTTON_PX} px frei`, async () => {
    await withPhoneWindow({ size: IPHONE_UPRIGHT, handyFenster: null }, async (tab) => {
      const { bottom, buttons } = await tab.evaluate(SHEET);
      const connect = buttons.find(({ text }) => text === CONNECT);
      assert.ok(connect, `Der Knopf „${CONNECT}“ fehlt, da stehen: ${buttons.map(({ text }) => text).join(", ")}`);
      assertAbout(bottom - connect.bottom, FREE_BELOW_BUTTON_PX, "Der Abstand unter dem Knopf stimmt nicht");
    });
  });
});
