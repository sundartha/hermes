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

const UPRIGHT_IPADS = Object.freeze([{ width: 820, height: 1106 }, { width: 834, height: 1112 }]);
const NARROWEST_WITH_LARGE_NUMBER = Object.freeze({ width: 760, height: 1000 });
const WIDEST_NUMBER = "+448888888888";
const NOTES = Object.freeze({
  de: { number: "Nummer von Hermes", filled: ["Gesprächszeit übrig", "Dein Handy", "Abo", "Wenn du nicht rangehst"], conversations: "Deine Gespräche" },
  en: { number: "Hermes’s number", filled: ["Talk time left", "Your phone", "Subscription", "When you don’t pick up"], conversations: "Your conversations" },
});
const HALF_PERCENT = 50;
const CONVERSATIONS_HEIGHT_PX = 156;
const SAME_GAP_PX = 2;

const NOTE_BOXES = inPage(`(() => {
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
    top: Math.min(...boxes.map(({ top }) => top)),
    bottom: Math.max(...boxes.map(({ bottom }) => bottom)),
    left: Math.min(...boxes.map(({ left }) => left)),
    right: Math.max(...boxes.map(({ right }) => right)),
  });
  const notes = [...document.querySelectorAll("aside section")].filter(isShown).map((note) => {
    const { top, bottom, height } = boxOf(note);
    const content = around([...textBoxes(note), ...[...note.querySelectorAll("button, a")].filter(isShown).map(boxOf)]);
    return { title: oneLine(note.querySelector("h2").textContent), top, bottom, height: Math.round(height), contentPercent: Math.round((100 * (content.bottom - content.top)) / height) };
  });
  const digits = document.getElementById("kb-nummer-ziffern");
  const paper = digits.closest("section");
  const { paddingLeft, paddingRight } = getComputedStyle(paper);
  return {
    notes,
    gapAbove: Math.min(...notes.map(({ top }) => top)),
    gapBelow: document.querySelector(".borte").getBoundingClientRect().top - Math.max(...notes.map(({ bottom }) => bottom)),
    number: { ...around(textBoxes(digits)), lines: new Set(textBoxes(digits).map(({ top }) => Math.round(top))).size },
    copy: boxOf(document.getElementById("kb-nummer-kopieren")),
    inner: { left: boxOf(paper).left + parseFloat(paddingLeft), right: boxOf(paper).right - parseFloat(paddingRight) },
  };
})()`);

async function measureNotes({ size, lang = "de", calls = 0, shown = NUMBER_SHOWN, ...customer }) {
  let measured;
  const reply = ({ language }) => account({ language, calls: SIX.slice(0, calls), privateNumber: "+491701234567", minutePacks: { packs: PACKS }, ...customer });
  await withTab({ size, lang, reply }, async (tab) => {
    await openPage(tab);
    await lookWhen(tab, `Die Nummer steht als „${shown}“ da`, textIsShown(shown));
    await tab.evaluate("scrollTo(0, document.documentElement.scrollHeight)");
    await tab.until("Die Seite steht ganz unten", AT_THE_END);
    measured = await tab.evaluate(NOTE_BOXES);
  });
  return measured;
}

const noteCalled = (notes, title) => {
  const note = notes.find((one) => one.title === title);
  assert.ok(note, `Die Karte „${title}“ fehlt, da sind: ${notes.map((one) => one.title).join(", ")}`);
  return note;
};

function assertHalfFilled(notes, title) {
  const { contentPercent, height } = noteCalled(notes, title);
  assert.ok(contentPercent >= HALF_PERCENT, `Der Inhalt der Karte „${title}“ nimmt ${contentPercent} % ihrer ${height} px Höhe ein, mindestens ${HALF_PERCENT} % sollen es sein`);
}

describe("Neuer Kundenbereich /app: Ohne Anrufe ist auf dem hochkant gehaltenen iPad keine Karte größtenteils leer", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const { size, lang } of UPRIGHT_IPADS.flatMap((one) => [{ size: one, lang: "de" }, { size: one, lang: "en" }])) {
    const where = `${size.width} × ${size.height} px (${lang}), ohne Anrufe`;
    const { number, filled, conversations } = NOTES[lang];

    test(`${where}: Der Inhalt der Karte „${number}“ nimmt mindestens die Hälfte ihrer Höhe ein`, async () => {
      const { notes } = await measureNotes({ size, lang });
      assertHalfFilled(notes, number);
    });

    test(`${where}: Der Platz der Nummer geht nicht als leere Fläche an eine andere Karte`, async () => {
      const { notes } = await measureNotes({ size, lang });
      for (const title of filled) assertHalfFilled(notes, title);
      const { height } = noteCalled(notes, conversations);
      assert.ok(height <= CONVERSATIONS_HEIGHT_PX, `Die Karte „${conversations}“ ist ${height} px hoch, höchstens ${CONVERSATIONS_HEIGHT_PX} px sollen es sein`);
    });

    test(`${where}: Ganz unten ist unter den Karten bis zur Borte so viel Platz wie über ihnen`, async () => {
      const { gapAbove, gapBelow } = await measureNotes({ size, lang });
      assert.ok(Math.abs(gapBelow - gapAbove) <= SAME_GAP_PX, `Unter den Karten sind ${gapBelow} px frei, über ihnen ${gapAbove} px`);
    });
  }

  for (const size of [NARROWEST_WITH_LARGE_NUMBER, UPRIGHT_IPADS[0]]) {
    test(`${size.width} × ${size.height} px, ohne Anrufe: Auch die breiteste britische Nummer steht in einer Zeile auf ihrer Karte, ohne über den Rand oder unter „Kopieren“ zu ragen`, async () => {
      const { number, copy, inner } = await measureNotes({ size, number: WIDEST_NUMBER, numberCountry: "GB", shown: WIDEST_NUMBER });
      assert.equal(number.lines, 1, `Die Nummer steht in ${number.lines} Zeilen`);
      assert.ok(number.left >= inner.left - 1 && number.right <= inner.right + 1, `Die Nummer reicht von ${number.left} bis ${number.right} px, Platz ist von ${inner.left} bis ${inner.right} px`);
      assert.ok(copy.left >= number.right || copy.top >= number.bottom, `„Kopieren“ (ab ${copy.left} px von links, ${copy.top} px von oben) überdeckt die Nummer (bis ${number.right} px, ${number.bottom} px)`);
    });
  }

  test("820 × 1106 px, 3 Anrufe: „Kopieren“ steht wie bisher rechts neben der Nummer", async () => {
    const { number, copy } = await measureNotes({ size: UPRIGHT_IPADS[0], calls: THREE });
    assert.ok(copy.left >= number.right, `„Kopieren“ beginnt bei ${copy.left} px, die Nummer endet erst bei ${number.right} px`);
    assert.ok(copy.top < number.bottom, `„Kopieren“ beginnt bei ${copy.top} px und damit unter der Nummer, die bei ${number.bottom} px endet`);
  });
});
