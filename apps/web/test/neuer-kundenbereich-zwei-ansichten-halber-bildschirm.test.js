import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { resizablePages } from "./gemeinsame-seite.js";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, NUMBER_SHOWN, SKIP, account, lookWhen, openAccountTab, openPage, startAccountSite, stopAccountSite, textIsShown,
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
const accountWithCalls = (count, customer) => ({ language }) =>
  account({ language, calls: SIX.slice(0, count), privateNumber: "+491701234567", minutePacks: { packs: PACKS }, ...customer });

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

const { onResized, describePages } = resizablePages(async ({ size, lang, calls, customer, shown = NUMBER_SHOWN }) => {
  const tab = await openAccountTab({ size, lang, reply: accountWithCalls(calls, customer) });
  await openPage(tab);
  await lookWhen(tab, `Die Nummer steht als „${shown}“ da`, textIsShown(shown));
  return tab;
});

const onHalfScreen = (name, { calls, ...view }, check) => onResized(name, { situation: `${calls} Anrufe`, calls, ...view }, check);

async function scrollToEnd(tab) {
  await tab.evaluate("scrollTo(0, document.documentElement.scrollHeight)");
  await tab.until("Die Seite steht ganz unten", AT_THE_END);
}

function twoViewsTests() {
  for (const { size, lang, calls } of CASES) {
    const where = `${size.width} × ${size.height} px (${lang}), ${calls} Anrufe`;

    onHalfScreen(`${where}: Ohne Scrollen ist alles zu den Anrufen ganz zu sehen, und kein Zettel ragt angeschnitten ins Fenster`, { size, lang, calls }, async (tab) => {
      const { callsBottom, firstNoteTop, screen } = await tab.evaluate(notesAndCalls);
      assert.ok(callsBottom <= screen, `Die Anrufe enden bei ${callsBottom} px, das Fenster bei ${screen} px`);
      assert.ok(firstNoteTop >= screen, `Der erste Zettel beginnt schon bei ${firstNoteTop} px, das Fenster endet bei ${screen} px`);
    });

    onHalfScreen(`${where}: Ganz unten sind alle Zettel und der Fuß ganz zu sehen und von den Anrufen nichts mehr`, { size, lang, calls }, async (tab) => {
      await scrollToEnd(tab);
      const { callsBottom, firstNoteTop, footerBottom, screen } = await tab.evaluate(notesAndCalls);
      assert.ok(callsBottom <= 0, `Von den Anrufen sind noch ${callsBottom} px zu sehen`);
      assert.ok(firstNoteTop >= 0, `Der erste Zettel ist oben um ${-firstNoteTop} px abgeschnitten`);
      assert.ok(footerBottom <= screen, `Der Fuß endet bei ${footerBottom} px, das Fenster bei ${screen} px`);
    });
  }
}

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

const onNotes = (name, { lang = "de", calls = 0, ...view }, check) =>
  onHalfScreen(name, { lang, calls, ...view }, async (tab) => {
    await scrollToEnd(tab);
    check(await tab.evaluate(NOTE_BOXES));
  });

const noteCalled = (notes, title) => {
  const note = notes.find((one) => one.title === title);
  assert.ok(note, `Die Karte „${title}“ fehlt, da sind: ${notes.map((one) => one.title).join(", ")}`);
  return note;
};

function assertHalfFilled(notes, title) {
  const { contentPercent, height } = noteCalled(notes, title);
  assert.ok(contentPercent >= HALF_PERCENT, `Der Inhalt der Karte „${title}“ nimmt ${contentPercent} % ihrer ${height} px Höhe ein, mindestens ${HALF_PERCENT} % sollen es sein`);
}

function filledNotesTests() {
  for (const { size, lang } of UPRIGHT_IPADS.flatMap((one) => [{ size: one, lang: "de" }, { size: one, lang: "en" }])) {
    const where = `${size.width} × ${size.height} px (${lang}), ohne Anrufe`;
    const { number, filled, conversations } = NOTES[lang];

    onNotes(`${where}: Der Inhalt der Karte „${number}“ nimmt mindestens die Hälfte ihrer Höhe ein`, { size, lang }, ({ notes }) => {
      assertHalfFilled(notes, number);
    });

    onNotes(`${where}: Der Platz der Nummer geht nicht als leere Fläche an eine andere Karte`, { size, lang }, ({ notes }) => {
      for (const title of filled) assertHalfFilled(notes, title);
      const { height } = noteCalled(notes, conversations);
      assert.ok(height <= CONVERSATIONS_HEIGHT_PX, `Die Karte „${conversations}“ ist ${height} px hoch, höchstens ${CONVERSATIONS_HEIGHT_PX} px sollen es sein`);
    });

    onNotes(`${where}: Ganz unten ist unter den Karten bis zur Borte so viel Platz wie über ihnen`, { size, lang }, ({ gapAbove, gapBelow }) => {
      assert.ok(Math.abs(gapBelow - gapAbove) <= SAME_GAP_PX, `Unter den Karten sind ${gapBelow} px frei, über ihnen ${gapAbove} px`);
    });
  }

  for (const size of [NARROWEST_WITH_LARGE_NUMBER, UPRIGHT_IPADS[0]]) {
    onNotes(`${size.width} × ${size.height} px, ohne Anrufe: Auch die breiteste britische Nummer steht in einer Zeile auf ihrer Karte, ohne über den Rand oder unter „Kopieren“ zu ragen`, { size, customer: { number: WIDEST_NUMBER, numberCountry: "GB" }, shown: WIDEST_NUMBER }, ({ number, copy, inner }) => {
      assert.equal(number.lines, 1, `Die Nummer steht in ${number.lines} Zeilen`);
      assert.ok(number.left >= inner.left - 1 && number.right <= inner.right + 1, `Die Nummer reicht von ${number.left} bis ${number.right} px, Platz ist von ${inner.left} bis ${inner.right} px`);
      assert.ok(copy.left >= number.right || copy.top >= number.bottom, `„Kopieren“ (ab ${copy.left} px von links, ${copy.top} px von oben) überdeckt die Nummer (bis ${number.right} px, ${number.bottom} px)`);
    });
  }

  onNotes("820 × 1106 px, 3 Anrufe: „Kopieren“ steht wie bisher rechts neben der Nummer", { size: UPRIGHT_IPADS[0], calls: THREE }, ({ number, copy }) => {
    assert.ok(copy.left >= number.right, `„Kopieren“ beginnt bei ${copy.left} px, die Nummer endet erst bei ${number.right} px`);
    assert.ok(copy.top < number.bottom, `„Kopieren“ beginnt bei ${copy.top} px und damit unter der Nummer, die bei ${number.bottom} px endet`);
  });
}

describe("Neuer Kundenbereich /app: Im halben Bildschirm und auf dem iPad hochkant stehen erst die Anrufe, dann die Zettel, und kein Zettel ist größtenteils leer", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  twoViewsTests();
  filledNotesTests();
  describePages();
});
