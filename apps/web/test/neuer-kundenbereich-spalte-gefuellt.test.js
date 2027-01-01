import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { resizablePages } from "./gemeinsame-seite.js";
import { CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED } from "./neue-seite-im-browser.js";
import { NO_SHEET, WINDOW_OPEN, inPage } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, NUMBER_SHOWN, SKIP, account, cardSays, lookWhen, openAccountTab, openPage, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const TABLET_SIDEWAYS = Object.freeze({ width: 1180, height: 746 });
const LOW_WINDOW = Object.freeze({ width: 1000, height: 700 });
const UPRIGHT_TABLET = Object.freeze({ width: 1024, height: 1366 });
const A_BIT_LOWER = Object.freeze({ width: 1024, height: 1356 });
const SMALL_UPRIGHT_TABLET = Object.freeze({ width: 820, height: 1106 });
const HALF_SCREEN = Object.freeze({ width: 900, height: 1043 });
const LARGE_TABLET_SIDEWAYS = Object.freeze({ width: 1376, height: 940 });
const WINDOWS_WITH_FLAT_HEAD = Object.freeze([TABLET_SIDEWAYS, { width: 1194, height: 752 }, { width: 1144, height: 997 }]);
const TWO = 2;
const THREE = 3;
const FOUR = 4;
const SIX = 6;
const SEVEN = 7;
const TWELVE = 12;
const FEW_CALLS = Object.freeze([1, TWO, THREE, FOUR]);
const casesFor = (sizes, counts) => sizes.flatMap((size) => ["de", "en"].flatMap((lang) => counts.map((calls) => ({ size, lang, calls }))));
const CASES = Object.freeze([...casesFor(WINDOWS_WITH_FLAT_HEAD, [...FEW_CALLS, TWELVE]), ...casesFor([LARGE_TABLET_SIDEWAYS], FEW_CALLS)]);

const NEWEST_FOUR = Object.freeze(["Agrippa", "Brutus", "Cicero", "Drusus"]);
const NEWEST_SIX = Object.freeze([...NEWEST_FOUR, "Ennius", "Fabius"]);
const NAMES = Object.freeze([...NEWEST_SIX, "Galba", "Hadrian", "Iulia", "Livia", "Marius", "Nerva"]);
const SEVENTH = "Galba";
const TWELFTH = "Nerva";
const MORE = "Ältere Anrufe";
const PACKS = Object.freeze([{ id: "klein", minutes: 20, amountCents: 499, currency: "eur" }]);

const IDEAS = Object.freeze([
  "Lass Hermes beim Zahnarzt einen Termin machen.",
  "Lass Hermes beim Italiener für Samstag reservieren.",
  "Lass Hermes fragen, ob mein Auto fertig ist.",
]);
const COPY = "Satz kopieren";
const RESTING_HINT = "Kopier einen Satz und gib ihn deinem Assistenten.";
const COPIED_HINT = "Der Satz liegt in deiner Zwischenablage. Füg ihn jetzt bei deinem Assistenten ein.";
const MARKED_HINT = "Der Satz ist markiert. Kopier ihn bitte selbst.";
const LONGER_THAN_FEEDBACK_STAYS_MS = 2000;

const MOST_EMPTY_PX = 80;
const SAME_HEIGHT_PX = 2;
const ROUNDING_PX = 1;

const NEWEST_DAY = 20;
const onDay = (time, index) => time.replace("2027-01-10", `2027-01-${NEWEST_DAY - index}`);
const callFrom = (name, index) => ({
  ...CALL,
  id: `call_${name}`,
  recipientName: name,
  startedAt: onDay(CALL.startedAt, index),
  answeredAt: onDay(CALL.answeredAt, index),
  endedAt: onDay(CALL.endedAt, index),
});
const customerWith = (count) => ({ language }) =>
  account({
    language,
    calls: NAMES.slice(0, count).map(callFrom),
    privateNumber: "+491701234567",
    minutePacks: { packs: PACKS },
  });

const LEFT_COLUMN = `
  const inLeftColumn = (selector) => [...document.querySelectorAll(selector)].filter((one) => isShown(one) && !one.closest("aside, dialog"));
  const isVisiblePart = (one) => isShown(one) && (one.matches("q, li img") || (!one.children.length && Boolean(oneLine(one.textContent))));
  const visibleParts = (root) => [root, ...root.querySelectorAll("*")].filter(isVisiblePart)
    .map((one) => (one.matches("img") ? one.parentElement : one).getBoundingClientRect());
  const ideas = inLeftColumn("main li").filter((one) => one.querySelector("q"));
  const calls = inLeftColumn("main li").filter((one) => !one.querySelector("q"));
  const nameOf = (call) => oneLine(call.querySelector("b").textContent);
  const sentenceOf = (idea) => oneLine(idea.querySelector("q").textContent);
`;
const readLeftColumn = (expression) => inPage(`(() => { ${LEFT_COLUMN}; return ${expression}; })()`);

const ENDS = readLeftColumn(`{
  content: Math.max(...inLeftColumn("main li, main button").flatMap(visibleParts).map(({ bottom }) => bottom)),
  boxes: Math.max(...inLeftColumn("main li, main button").map((one) => one.getBoundingClientRect().bottom)),
  card: shownCard().getBoundingClientRect().bottom,
}`);
const CALLS_AND_IDEAS = readLeftColumn(`{
  calls: calls.map(nameOf),
  ideas: ideas.map((idea) => ({ sentence: sentenceOf(idea), button: oneLine([...idea.querySelectorAll("button")].find(isShown)?.innerText ?? "") })),
}`);
const CALLS_AND_MORE = readLeftColumn(`{ calls: calls.map(nameOf), more: Boolean(shownButton("${MORE}")) }`);
const CALL_WITH_FOCUS = readLeftColumn("calls.filter((call) => call.contains(document.activeElement)).map(nameOf)");
const MORE_BUTTON = inPage(`shownButton("${MORE}")`);
const rowOf = (name) => inPage(`callRow("${name}")`);
const ROW_HEIGHTS = readLeftColumn("calls.map((call) => call.getBoundingClientRect().height)");
const STACK = readLeftColumn(`{
  parts: inLeftColumn("main h2, main h3, main p, main li").map((one) => {
    const boxes = [one.getBoundingClientRect(), ...visibleParts(one)];
    return {
      text: oneLine(one.innerText),
      top: Math.min(...boxes.map(({ top }) => top)),
      bottom: Math.max(...boxes.map(({ bottom }) => bottom)),
      right: Math.max(...boxes.map(({ right }) => right)),
    };
  }),
  cardLeft: shownCard().getBoundingClientRect().left,
  sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
}`);
const SHOWN_IDEAS = readLeftColumn("ideas.map(sentenceOf)");
const FIRST_COPY_BUTTON = readLeftColumn(`ideas[0].querySelector("button")`);
const IDEA_WITH_FOCUS = readLeftColumn(`ideas.filter((idea) => idea.querySelector("button") === document.activeElement).map(sentenceOf)`);

const caseName = ({ size, lang, calls }) => `${size.width} × ${size.height} px, ${lang}, ${calls} ${calls === 1 ? "Anruf" : "Anrufe"}`;

async function showCalls(tab) {
  await openPage(tab);
  await tab.until("Die Anrufe stehen da", textIsShown(NAMES[0]));
  await lookWhen(tab, `Die Karte zeigt die Nummer „${NUMBER_SHOWN}“`, cardSays(NUMBER_SHOWN));
}

async function withCalls({ size, calls, ...options }, check) {
  await withTab({ size, reply: customerWith(calls), ...options }, async (tab) => {
    await showCalls(tab);
    await check(tab);
  });
}

const { onResized, describePages } = resizablePages(async ({ size, lang, calls }) => {
  const tab = await openAccountTab({ size, lang, reply: customerWith(calls) });
  await showCalls(tab);
  return tab;
});

const onCalls = (name, { size, lang = "de", calls }, check) => onResized(name, { situation: `${calls} Anrufe`, size, lang, calls }, check);

async function assertColumnEndsWithCard(tab) {
  const { content, boxes, card } = await tab.evaluate(ENDS);
  assert.ok(card - content <= MOST_EMPTY_PX, `Unter dem letzten Inhalt links sind ${card - content} px leer, höchstens ${MOST_EMPTY_PX} px sollen es sein`);
  assert.ok(boxes - card <= ROUNDING_PX, `Die linke Spalte ragt ${boxes - card} px unter die Karte rechts hinaus`);
}

function filledColumnTests() {
  for (const one of CASES) {
    onCalls(`${caseName(one)}: Die linke Spalte ist bis zum Ende der Karte rechts gefüllt und ragt nicht darüber hinaus`, one, assertColumnEndsWithCard);

    onCalls(`${caseName(one)}: Anrufe und Vorschläge stehen untereinander, ohne einander oder die Karte zu überdecken oder seitlich überzulaufen`, one, async (tab) => {
      const { parts, cardLeft, sideways } = await tab.evaluate(STACK);
      const overlapping = parts.slice(1).filter(({ top }, index) => top < parts[index].bottom - ROUNDING_PX);
      const intoCard = parts.filter(({ right }) => right > cardLeft);
      assert.deepEqual(overlapping, [], "Diese Teile beginnen, bevor der Teil darüber zu Ende ist");
      assert.deepEqual(intoCard, [], `Diese Teile ragen in die Karte, die bei ${cardLeft} px beginnt`);
      assert.equal(sideways, 0, `Die Seite lässt sich um ${sideways} px zur Seite schieben`);
    });
  }

  onCalls("1180 × 746 px: Unter drei Anrufen stehen alle drei Vorschläge, jeder mit „Satz kopieren“", { size: TABLET_SIDEWAYS, calls: THREE }, async (tab) => {
    assert.deepEqual(await tab.evaluate(CALLS_AND_IDEAS), {
      calls: ["Agrippa", "Brutus", "Cicero"],
      ideas: IDEAS.map((sentence) => ({ sentence, button: COPY })),
    });
  });

  onCalls("1180 × 746 px: Drei Anrufe teilen sich den Platz gleichmäßig, ihre Zeilen sind gleich hoch", { size: TABLET_SIDEWAYS, calls: THREE }, async (tab) => {
    const heights = await tab.evaluate(ROW_HEIGHTS);
    assert.equal(heights.length, THREE);
    assert.ok(Math.max(...heights) - Math.min(...heights) <= SAME_HEIGHT_PX, `Die Zeilen sind verschieden hoch: ${heights.join(", ")} px`);
  });

  onCalls("1000 × 700 px: Passen unter vier Anrufe nicht alle Vorschläge, stehen nur so viele da, wie neben die Karte passen", { size: LOW_WINDOW, calls: FOUR }, async (tab) => {
    const { calls, ideas } = await tab.evaluate(CALLS_AND_IDEAS);
    assert.deepEqual(calls, ["Agrippa", "Brutus", "Cicero", "Drusus"]);
    assert.ok(ideas.length >= 1 && ideas.length < IDEAS.length, `Es stehen ${ideas.length} Vorschläge da, einer oder zwei sollen es sein`);
    await assertColumnEndsWithCard(tab);
  });

  onCalls("820 × 1106 px: Auf dem iPad hochkant stehen drei Anrufe ohne Vorschläge da", { size: SMALL_UPRIGHT_TABLET, calls: THREE }, async (tab) => {
    assert.deepEqual(await tab.evaluate(CALLS_AND_IDEAS), { calls: ["Agrippa", "Brutus", "Cicero"], ideas: [] });
  });
}

async function assertCallsShown(tab, expected, message) {
  assert.deepEqual(await tab.evaluate(CALLS_AND_MORE), expected, message);
}

async function showOlderCalls(tab) {
  await tab.clickOn(`„${MORE}“`, MORE_BUTTON);
  await tab.settle();
}

async function openAndCloseCall(tab, name) {
  await tab.clickOn(`Die Zeile von „${name}“`, rowOf(name));
  await tab.until(`Der Anruf „${name}“ ist offen`, WINDOW_OPEN);
  await tab.press("Escape");
  await tab.until(`Der Anruf „${name}“ ist zu`, NO_SHEET);
  await tab.settle();
}

function asManyCallsAsFitTests() {
  onCalls("1180 × 746 px: Von zwölf Anrufen stehen die sechs neuesten da, so viele wie neben die Karte passen, und darunter „Ältere Anrufe“", { size: TABLET_SIDEWAYS, calls: TWELVE }, async (tab) => {
    await assertCallsShown(tab, { calls: NEWEST_SIX, more: true });
    assert.deepEqual(await tab.evaluate(SHOWN_IDEAS), [], "Vorschläge nehmen den Anrufen den Platz weg");
  });

  onCalls("1180 × 746 px: Sieben Anrufe passen neben die Karte und stehen alle da, ohne „Ältere Anrufe“", { size: TABLET_SIDEWAYS, calls: SEVEN }, async (tab) => {
    await assertCallsShown(tab, { calls: [...NEWEST_SIX, SEVENTH], more: false });
    await assertColumnEndsWithCard(tab);
  });

  onCalls("1180 × 746 px: Die sechs Zeilen neben der Karte teilen sich den Platz gleichmäßig und sind gleich hoch", { size: TABLET_SIDEWAYS, calls: TWELVE }, async (tab) => {
    const heights = await tab.evaluate(ROW_HEIGHTS);
    assert.equal(heights.length, SIX, `Es stehen ${heights.length} Zeilen da, sechs sollen es sein`);
    assert.ok(Math.max(...heights) - Math.min(...heights) <= SAME_HEIGHT_PX, `Die Zeilen sind verschieden hoch: ${heights.join(", ")} px`);
  });

  onCalls("1376 × 940 px: Alle zwölf Anrufe stehen in der Liste, und ganz nach unten gescrollt endet sie mit der Karte", { size: LARGE_TABLET_SIDEWAYS, calls: TWELVE }, async (tab) => {
    await assertCallsShown(tab, { calls: NAMES, more: false });
    await tab.evaluate(`${rowOf(TWELFTH)}.scrollIntoView({ block: "end", behavior: "instant" })`);
    await assertColumnEndsWithCard(tab);
  });

  test("Wird das Fenster von 1180 × 746 auf 900 × 1043 px gezogen, stehen vier von sechs Anrufen da, und zurück wieder alle sechs", async () => {
    await withCalls({ size: TABLET_SIDEWAYS, calls: SIX }, async (tab) => {
      await assertCallsShown(tab, { calls: NEWEST_SIX, more: false }, "1180 × 746 px, vor dem Ziehen");
      await tab.resize(HALF_SCREEN);
      await assertCallsShown(tab, { calls: NEWEST_FOUR, more: true }, "900 × 1043 px");
      await tab.resize(TABLET_SIDEWAYS);
      await assertCallsShown(tab, { calls: NEWEST_SIX, more: false }, "1180 × 746 px, nach dem Zurückziehen");
    });
  });
}

function olderCallsTests() {
  test("1180 × 746 px: „Ältere Anrufe“ zeigt alle zwölf vom neuesten zum ältesten, verschwindet und setzt den Fokus auf den siebten", async () => {
    await withCalls({ size: TABLET_SIDEWAYS, calls: TWELVE }, async (tab) => {
      await showOlderCalls(tab);
      await assertCallsShown(tab, { calls: NAMES, more: false });
      assert.deepEqual(await tab.evaluate(CALL_WITH_FOCUS), [SEVENTH], "Der Fokus steht nicht auf dem ersten Anruf, der dazugekommen ist");
    });
  });

  test("1180 × 746 px: Wer nach „Ältere Anrufe“ den zwölften Anruf öffnet und schließt, sieht weiter alle und ist wieder auf dessen Zeile", async () => {
    await withCalls({ size: TABLET_SIDEWAYS, calls: TWELVE }, async (tab) => {
      await showOlderCalls(tab);
      await openAndCloseCall(tab, TWELFTH);
      await assertCallsShown(tab, { calls: NAMES, more: false });
      assert.deepEqual(await tab.evaluate(CALL_WITH_FOCUS), [TWELFTH], "Der Fokus steht nicht auf der Zeile des geschlossenen Anrufs");
    });
  });

  test("Wird das Fenster von 1376 × 940 auf 1180 × 746 px gezogen, bleibt der zuletzt geöffnete zwölfte Anruf stehen, und die Spalte endet mit der Karte", async () => {
    await withCalls({ size: LARGE_TABLET_SIDEWAYS, calls: TWELVE }, async (tab) => {
      await openAndCloseCall(tab, TWELFTH);
      await tab.resize(TABLET_SIDEWAYS);
      await assertCallsShown(tab, { calls: ["Agrippa", "Brutus", "Cicero", "Drusus", "Ennius", TWELFTH], more: true });
      assert.deepEqual(await tab.evaluate(CALL_WITH_FOCUS), [TWELFTH], "Der Fokus steht nicht mehr auf der Zeile des zuletzt geöffneten Anrufs");
      await assertColumnEndsWithCard(tab);
    });
  });
}

async function copyFirstIdea(tab, hint) {
  const ideas = await tab.evaluate(SHOWN_IDEAS);
  assert.equal(ideas[0], IDEAS[0], "Unter den vier Anrufen steht der erste Vorschlag nicht");
  await tab.clickOn(`„${COPY}“ am ersten Vorschlag`, FIRST_COPY_BUTTON);
  await tab.until(`„${hint}“ steht da`, textIsShown(hint));
  return ideas;
}

function copyTests() {
  test("1024 × 1366 px: Nach „Satz kopieren“ bleiben Vorschlag, Bestätigung und Fokus stehen, auch wenn sich das Fenster dabei ändert", async () => {
    await withCalls({ size: UPRIGHT_TABLET, calls: FOUR, testuhr: true, beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      const ideas = await copyFirstIdea(tab, COPIED_HINT);
      await tab.resize(A_BIT_LOWER);
      assert.deepEqual(await tab.evaluate(SHOWN_IDEAS), ideas, "Während der Bestätigung stehen andere Vorschläge da als vorher");
      assert.ok(await tab.evaluate(textIsShown(COPIED_HINT)), `„${COPIED_HINT}“ ist nicht mehr zu lesen`);
      assert.deepEqual(await tab.evaluate(IDEA_WITH_FOCUS), [IDEAS[0]], "Der Fokus liegt nicht mehr auf dem Knopf des kopierten Vorschlags");

      await uhrVorstellen(tab, LONGER_THAN_FEEDBACK_STAYS_MS);
      assert.ok(await tab.evaluate(textIsShown(RESTING_HINT)), `„${RESTING_HINT}“ steht nach der Bestätigung nicht wieder da`);
      assert.deepEqual(await tab.evaluate(SHOWN_IDEAS), ideas, "Nach der Bestätigung stehen andere Vorschläge da als vorher");
    });
  });

  test("1024 × 1366 px: Verweigert der Browser das Kopieren, bleibt der Vorschlag mit dem Hinweis dazu stehen, auch wenn sich das Fenster ändert", async () => {
    await withCalls({ size: UPRIGHT_TABLET, calls: FOUR, beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      const ideas = await copyFirstIdea(tab, MARKED_HINT);
      await tab.resize(A_BIT_LOWER);
      assert.deepEqual(await tab.evaluate(SHOWN_IDEAS), ideas, "Nach dem verweigerten Kopieren stehen andere Vorschläge da als vorher");
      assert.ok(await tab.evaluate(textIsShown(MARKED_HINT)), `„${MARKED_HINT}“ ist nicht mehr zu lesen`);
    });
  });
}

describe("Neuer Kundenbereich /app: Die linke Spalte ist auf dem iPad quer bis unten gefüllt, egal wie viele Anrufe es gibt", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  filledColumnTests();
  asManyCallsAsFitTests();
  olderCallsTests();
  copyTests();
  describePages();
});
