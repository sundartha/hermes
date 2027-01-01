import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { resizablePages } from "./gemeinsame-seite.js";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import {
  CONNECT_TITLE, CONNECT_TITLE_EN, NUMBER_SHOWN, SKIP, account, boxOf, isShown, oneLine, openAccountTab, openWithNumber, startAccountSite, stopAccountSite,
} from "./neuer-kundenbereich-im-browser.js";

const AIR_PX = 14;
const FINGER_PX = 44;
const PHONES = Object.freeze([
  { width: 360, height: 640 },
  { width: 375, height: 667 },
  { width: 393, height: 695 },
  { width: 402, height: 714 },
  { width: 440, height: 800 },
]);
const WORDS = Object.freeze({
  de: { title: CONNECT_TITLE, buttons: ["Claude", "Andere KI"], hint: "Danach sagst du ihm zum Beispiel:", number: NUMBER_SHOWN },
  en: { title: CONNECT_TITLE_EN, buttons: ["Claude", "Another AI"], hint: "Then you can say, for example:", number: NUMBER_SHOWN },
});

function measureFirstScreen({ title, buttons, hint, number }) {
  const find = (selector, matches, what) => {
    const found = [...document.querySelectorAll(selector)].find((element) => isShown(element) && matches(oneLine(element.innerText)));
    if (!found) throw new Error(`Nicht zu sehen: ${what}`);
    return found;
  };
  const lineAbove = (element) => {
    const { borderTopWidth, borderTopStyle, borderTopColor } = getComputedStyle(element);
    return parseFloat(borderTopWidth) > 0 && borderTopStyle !== "none" && !/, 0\)$|\/ 0\)$/.test(borderTopColor);
  };
  const boxOfLetters = (element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (!oneLine(walker.currentNode.data)) continue;
      const letters = document.createRange();
      letters.selectNodeContents(walker.currentNode);
      return boxOf(letters);
    }
    throw new Error("Ein Knopf hat keine Beschriftung");
  };

  const heading = find("h2", (text) => text === title, `Überschrift „${title}“`);
  const choices = buttons.map((name) => find("a, button", (text) => text === name, `Knopf „${name}“`));
  const hintText = find("p", (text) => text === hint, `„${hint}“`);
  let ruled = hintText;
  while (ruled && !lineAbove(ruled)) ruled = ruled.parentElement;
  if (!ruled || ruled.contains(choices[0])) throw new Error(`Zwischen den Knöpfen und „${hint}“ ist keine Trennlinie zu sehen`);

  return {
    screen: innerHeight,
    scrolled: scrollY,
    heading: boxOf(heading),
    choices: choices.map((button, index) => ({
      name: buttons[index],
      ...boxOf(button),
      letters: boxOfLetters(button),
      logos: [...button.querySelectorAll("svg, img")].filter(isShown).map(boxOf),
    })),
    line: boxOf(ruled).top,
    hint: boxOf(hintText),
    example: boxOf(find("q", (text) => text.length > 0, "Beispielsatz")),
    card: boxOf(find("aside section", (text) => text.includes(number), `Zettel mit der Nummer ${number}`)),
  };
}

const overlap = (one, other) => one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;
const isInside = (inner, outer) => inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;

function overlapsDownThePage({ heading, choices, line, hint, example, card }) {
  const steps = [
    ["Überschrift und Knöpfe", heading.bottom, Math.min(...choices.map(({ top }) => top))],
    ["Knöpfe und Trennlinie", Math.max(...choices.map(({ bottom }) => bottom)), line],
    ["Trennlinie und Einleitung des Beispielsatzes", line, hint.top],
    ["Einleitung und Beispielsatz", hint.bottom, example.top],
    ["Beispielsatz und Zettel mit der Nummer", example.bottom, card.top],
  ];
  return steps.filter(([, end, start]) => end > start).map(([names, end, start]) => `${names}: um ${end - start} px`);
}

function faultsInButton({ name, letters, logos, ...button }) {
  return [
    logos.length === 0 && `„${name}“ zeigt kein Logo`,
    !isInside(letters, button) && `Die Beschriftung „${name}“ ragt aus dem Knopf`,
    logos.some((logo) => !isInside(logo, button)) && `Ein Logo ragt aus dem Knopf „${name}“`,
    logos.some((logo) => overlap(logo, letters)) && `Ein Logo überdeckt die Beschriftung „${name}“`,
  ].filter(Boolean);
}

const { onResized, describePages } = resizablePages(async ({ size, lang }) => {
  const tab = await openAccountTab({ size, lang, reply: ({ language }) => account({ language, calls: [] }) });
  await openWithNumber(tab);
  return tab;
});

const onFirstScreen = (name, { size, lang }, check) =>
  onResized(name, { size, lang }, async (tab) => check(await tab.evaluate(inPage(`(${measureFirstScreen})(${JSON.stringify(WORDS[lang])})`))));

describe("Kundenbereich /app am Handy, noch ohne Anrufe: Der erste Bildschirm ist aufgeräumt", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const size of PHONES) {
    for (const lang of ["de", "en"]) {
      const where = `${size.width} × ${size.height} px (${lang})`;

      onFirstScreen(`${where}: Unter „${WORDS[lang].buttons.join("“ und „")}“ sind bis zur Trennlinie mindestens ${AIR_PX} px frei`, { size, lang }, ({ choices, line }) => {
        const tooClose = choices.filter(({ bottom }) => line - bottom < AIR_PX).map(({ name, bottom }) => `„${name}“: ${line - bottom} px`);
        assert.deepEqual(tooClose, [], `Zu nah an der Trennlinie, erwartet sind mindestens ${AIR_PX} px`);
      });

      onFirstScreen(`${where}: Ohne Scrollen ist der Zettel mit der Nummer von Hermes ganz zu sehen`, { size, lang }, ({ card, screen, scrolled }) => {
        assert.equal(scrolled, 0, "Die Seite ist schon gescrollt");
        assert.ok(card.bottom <= screen, `Der Zettel endet bei ${card.bottom} px, der Bildschirm bei ${screen} px`);
      });

      onFirstScreen(`${where}: Beide Knöpfe sind mindestens ${FINGER_PX} px hoch`, { size, lang }, ({ choices }) => {
        const tooSmall = choices.filter(({ height }) => height < FINGER_PX).map(({ name, height }) => `„${name}“: ${height} px`);
        assert.deepEqual(tooSmall, [], `Zu klein für den Finger, erwartet sind mindestens ${FINGER_PX} px`);
      });

      onFirstScreen(`${where}: Von der Überschrift bis zur Nummer überdeckt nichts etwas anderes`, { size, lang }, (seen) => {
        const [claude, other] = seen.choices;
        assert.deepEqual(overlapsDownThePage(seen), [], "Diese Teile überschneiden sich");
        assert.equal(overlap(claude, other), false, "Die beiden Knöpfe überdecken einander");
        assert.deepEqual(seen.choices.flatMap(faultsInButton), [], "Logo und Beschriftung müssen getrennt im Knopf stehen");
      });
    }
  }

  describePages();
});
