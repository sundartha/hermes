import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, NUMBER_SHOWN, SKIP, account, lookWhen, openPage, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const HALF_OF_A_MAC = Object.freeze({ width: 803, height: 1000 });
const HALF_OF_A_SMALL_MAC = Object.freeze({ width: 735, height: 830 });
const HALF_OF_A_WIDE_SCREEN = Object.freeze({ width: 900, height: 953 });
const UPRIGHT_TABLET = Object.freeze({ width: 768, height: 1024 });
const NARROW_WINDOW = Object.freeze({ width: 600, height: 900 });
const PACKS = Object.freeze([{ id: "klein", minutes: 20, amountCents: 499, currency: "eur" }]);
const SIX = Object.freeze(["Agrippa", "Brutus", "Cicero", "Drusus", "Ennius", "Fabius"].map((name) => ({ ...CALL, id: `call_${name}`, recipientName: name })));
const TWO = 2;
const THREE = 3;
const ALL_COUNTS = Object.freeze([0, 1, TWO, THREE, SIX.length]);
const CASES = Object.freeze([
  ...ALL_COUNTS.map((calls) => ({ size: HALF_OF_A_MAC, lang: "de", calls })),
  ...ALL_COUNTS.map((calls) => ({ size: HALF_OF_A_MAC, lang: "en", calls })),
  { size: HALF_OF_A_SMALL_MAC, lang: "de", calls: 2 },
  { size: HALF_OF_A_SMALL_MAC, lang: "de", calls: SIX.length },
  { size: HALF_OF_A_WIDE_SCREEN, lang: "de", calls: 1 },
  { size: UPRIGHT_TABLET, lang: "en", calls: 2 },
  { size: NARROW_WINDOW, lang: "de", calls: 2 },
]);
const accountWithCalls = (count) => ({ language }) => account({ language, calls: SIX.slice(0, count), privateNumber: "+491701234567", minutePacks: { packs: PACKS } });

const notesAndCalls = inPage(`(() => {
  const edges = (element) => { const { top, bottom } = element.getBoundingClientRect(); return { top: Math.round(top), bottom: Math.round(bottom) }; };
  const notes = [...document.querySelectorAll("aside section")].filter(isShown).map(edges);
  const calls = [...document.querySelectorAll("main li, main q, main button")].filter((one) => isShown(one) && !one.closest("aside")).map(edges);
  return {
    firstNoteTop: Math.min(...notes.map(({ top }) => top)),
    callsBottom: Math.max(...calls.map(({ bottom }) => bottom)),
    footerBottom: edges(document.querySelector("footer")).bottom,
    screen: innerHeight,
  };
})()`);
const AT_THE_END = "scrollY > 0 && Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight";

async function withHalfScreen({ size, lang, calls }, check) {
  await withTab({ size, lang, reply: accountWithCalls(calls) }, async (tab) => {
    await openPage(tab);
    await lookWhen(tab, `Die Nummer steht als „${NUMBER_SHOWN}“ da`, textIsShown(NUMBER_SHOWN));
    await check(tab);
  });
}

describe("Neuer Kundenbereich /app: Im halben Bildschirm gibt es zwei Ansichten, erst die Anrufe, dann die Zettel", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const { size, lang, calls } of CASES) {
    const where = `${size.width} × ${size.height} px (${lang}), ${calls} Anrufe`;

    test(`${where}: Ohne Scrollen ist alles zu den Anrufen ganz zu sehen, und kein Zettel ragt angeschnitten ins Fenster`, async () => {
      await withHalfScreen({ size, lang, calls }, async (tab) => {
        const { callsBottom, firstNoteTop, screen } = await tab.evaluate(notesAndCalls);
        assert.ok(callsBottom <= screen, `Die Anrufe enden bei ${callsBottom} px, das Fenster bei ${screen} px`);
        assert.ok(firstNoteTop >= screen, `Der erste Zettel beginnt schon bei ${firstNoteTop} px, das Fenster endet bei ${screen} px`);
      });
    });

    test(`${where}: Ganz unten sind alle Zettel und der Fuß ganz zu sehen und von den Anrufen nichts mehr`, async () => {
      await withHalfScreen({ size, lang, calls }, async (tab) => {
        await tab.evaluate("scrollTo(0, document.documentElement.scrollHeight)");
        await tab.until("Die Seite steht ganz unten", AT_THE_END);
        const { callsBottom, firstNoteTop, footerBottom, screen } = await tab.evaluate(notesAndCalls);
        assert.ok(callsBottom <= 0, `Von den Anrufen sind noch ${callsBottom} px zu sehen`);
        assert.ok(firstNoteTop >= 0, `Der erste Zettel ist oben um ${-firstNoteTop} px abgeschnitten`);
        assert.ok(footerBottom <= screen, `Der Fuß endet bei ${footerBottom} px, das Fenster bei ${screen} px`);
      });
    });
  }
});
