import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { resizablePages } from "./gemeinsame-seite.js";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import {
  SKIP, account, lookWhen, openAccountTab, openPage, startAccountSite, stopAccountSite, textIsShown,
} from "./neuer-kundenbereich-im-browser.js";

const NARROWEST_WITH_LARGE_NUMBER = Object.freeze({ width: 760, height: 1000 });
const UPRIGHT_IPAD = Object.freeze({ width: 820, height: 1106 });
const PACKS = Object.freeze([{ id: "klein", minutes: 20, amountCents: 499, currency: "eur" }]);
const WIDEST_NUMBER = "+448888888888";
const accountWithWidestNumber = ({ language }) =>
  account({ language, calls: [], privateNumber: "+491701234567", minutePacks: { packs: PACKS }, number: WIDEST_NUMBER, numberCountry: "GB" });

const AT_THE_END = "scrollY > 0 && Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight";

const { onResized, describePages } = resizablePages(async ({ size, lang }) => {
  const tab = await openAccountTab({ size, lang, reply: accountWithWidestNumber });
  await openPage(tab);
  await lookWhen(tab, `Die Nummer steht als „${WIDEST_NUMBER}“ da`, textIsShown(WIDEST_NUMBER));
  return tab;
});

async function scrollToEnd(tab) {
  await tab.evaluate("scrollTo(0, document.documentElement.scrollHeight)");
  await tab.until("Die Seite steht ganz unten", AT_THE_END);
}

const NUMBER_NOTE = inPage(`(() => {
  const textBoxes = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const boxes = [];
    while (walker.nextNode()) {
      if (!oneLine(walker.currentNode.data) || !isShown(walker.currentNode.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      boxes.push(...range.getClientRects());
    }
    return boxes;
  };
  const around = (boxes) => ({
    bottom: Math.max(...boxes.map(({ bottom }) => bottom)),
    left: Math.min(...boxes.map(({ left }) => left)),
    right: Math.max(...boxes.map(({ right }) => right)),
  });
  const digits = document.getElementById("kb-nummer-ziffern");
  const paper = digits.closest("section");
  const { paddingLeft, paddingRight } = getComputedStyle(paper);
  return {
    number: { ...around(textBoxes(digits)), lines: new Set(textBoxes(digits).map(({ top }) => Math.round(top))).size },
    copy: boxOf(document.getElementById("kb-nummer-kopieren")),
    inner: { left: boxOf(paper).left + parseFloat(paddingLeft), right: boxOf(paper).right - parseFloat(paddingRight) },
  };
})()`);

describe("Neuer Kundenbereich /app: Im halben Bildschirm und auf dem iPad hochkant ist die Nummer von Hermes auf ihrer Karte ganz zu lesen", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const size of [NARROWEST_WITH_LARGE_NUMBER, UPRIGHT_IPAD]) {
    onResized(`${size.width} × ${size.height} px, ohne Anrufe: Auch die breiteste britische Nummer steht in einer Zeile auf ihrer Karte, ohne über den Rand oder unter „Kopieren“ zu ragen`, { size, lang: "de" }, async (tab) => {
      await scrollToEnd(tab);
      const { number, copy, inner } = await tab.evaluate(NUMBER_NOTE);
      assert.equal(number.lines, 1, `Die Nummer steht in ${number.lines} Zeilen`);
      assert.ok(number.left >= inner.left - 1 && number.right <= inner.right + 1, `Die Nummer reicht von ${number.left} bis ${number.right} px, Platz ist von ${inner.left} bis ${inner.right} px`);
      assert.ok(copy.left >= number.right || copy.top >= number.bottom, `„Kopieren“ (ab ${copy.left} px von links, ${copy.top} px von oben) überdeckt die Nummer (bis ${number.right} px, ${number.bottom} px)`);
    });
  }

  describePages();
});
