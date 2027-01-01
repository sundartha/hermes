import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { resizablePages } from "./gemeinsame-seite.js";
import { CLIPBOARD_ALLOWED } from "./neue-seite-im-browser.js";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, CONNECT_TITLE, NUMBER_SHOWN, PHONE, SKIP, account, lookWhen, openAccountTab, openPage, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const MAC = Object.freeze({ width: 1470, height: 777 });
const LARGE_SCREEN = Object.freeze({ width: 1920, height: 1080 });
const SMALL_NOTEBOOK = Object.freeze({ width: 1200, height: 700 });
const WIDE_WINDOW = Object.freeze({ width: 1800, height: 953 });
const HALF_SCREEN = Object.freeze({ width: 900, height: 1043 });
const HALF_OF_A_MAC = Object.freeze({ width: 803, height: 1000 });
const UPRIGHT_TABLET = Object.freeze({ width: 1024, height: 1366 });
const TALL_PHONE = Object.freeze({ width: 440, height: 795 });
const LONG_REQUEST = "Tisch für vier am Freitag um acht Uhr reservieren";
const TWO_LONG_CALLS = Object.freeze([
  { ...CALL, id: "erster-anruf", goal: LONG_REQUEST },
  { ...CALL, id: "zweiter-anruf", goal: LONG_REQUEST },
]);
const THREE_CALLS = Object.freeze(["erster", "zweiter", "dritter"].map((id) => ({ ...CALL, id })));
const EXAMPLES = Object.freeze([
  "Ruf beim Friseur an und verschieb meinen Termin.",
  "Lass Hermes beim Italiener für Samstag reservieren.",
  "Lass Hermes fragen, ob mein Auto fertig ist.",
]);
const WINDOW_BESIDE_ANOTHER = Object.freeze({ width: 1140, height: 953 });
const COPY = "Satz kopieren";
const COPIED_HINT = "Der Satz liegt in deiner Zwischenablage. Füg ihn jetzt bei deinem Assistenten ein.";
const IDEAS = Object.freeze([
  "Lass Hermes beim Zahnarzt einen Termin machen.",
  "Lass Hermes beim Italiener für Samstag reservieren.",
  "Lass Hermes fragen, ob mein Auto fertig ist.",
]);
const FIRST_IDEA = Object.freeze({ de: IDEAS[0], en: "Have Hermes book me a dentist appointment." });
const TWO_CALLS = Object.freeze(["erster", "zweiter"].map((id) => ({ ...CALL, id })));
const NEIGHBOURS = Object.freeze({
  de: ["Dein Handy", "Abo", "Wenn du nicht rangehst"],
  en: ["Your phone", "Subscription", "When you don’t pick up"],
});
const TALK_TIME = "Gesprächszeit übrig";
const INCLUDED = 100;
const HALF_LEFT = 53;
const BREATHING_ROOM_PX = 8;
const HEADING_TO_HOURGLASS_PX = 16;
const ALIGNED_PX = 4;
const EXAMPLE_LINES = 3;
const FITTING_A_LOW_WINDOW = 2;
const HALF = 0.5;
const PACKS = Object.freeze([{ id: "klein", minutes: 20, amountCents: 499, currency: "eur" }]);
const withTalkTimeLeft = (remainingMinutes) => ({ calls: [CALL], privateNumber: "+491701234567", includedMinutes: INCLUDED, remainingMinutes, minutePacks: { packs: PACKS } });
const CUSTOMERS = Object.freeze({
  "kein Anruf": { calls: [] },
  "ein Anruf": { calls: [CALL] },
  "zwei Anrufe": { calls: TWO_CALLS },
  "zwei Anrufe mit zweizeiligem Anliegen": { calls: TWO_LONG_CALLS },
  "drei Anrufe": { calls: THREE_CALLS },
  "ein Anruf, Handy verbunden": { calls: [CALL], privateNumber: "+491701234567" },
  "die Nummer wird eingerichtet": { calls: [], numberStatus: "provisioning" },
  "53 % übrig": withTalkTimeLeft(HALF_LEFT),
  "100 % übrig": withTalkTimeLeft(INCLUDED),
});
const TITLES = Object.freeze({
  "Hermes berichtet.": "ein Anruf",
  "Hermes ist bereit.": "kein Anruf",
  "Willkommen bei Hermes.": "die Nummer wird eingerichtet",
});
const having = (situation) => ({ language }) => account({ language, ...CUSTOMERS[situation] });

const ideaBoxes = inPage(`(() => {
  const ideas = [...document.querySelectorAll("main li")].filter((idea) => isShown(idea) && idea.querySelector("q"));
  const footer = document.querySelector("footer").getBoundingClientRect();
  return {
    sentences: ideas.map((idea) => oneLine(idea.querySelector("q").innerText).replace(/^[„“"]|[“”"]$/g, "")),
    boxes: ideas.map((idea) => { const { top, bottom } = idea.getBoundingClientRect(); return { top: Math.round(top), bottom: Math.round(bottom) }; }),
    headSides: ideas.map((idea) => {
      const head = idea.querySelector("img").parentElement.getBoundingClientRect();
      const sentence = idea.querySelector("q").getBoundingClientRect();
      if (head.right <= sentence.left) return "links";
      return head.left >= sentence.right ? "rechts" : "auf dem Satz";
    }),
    footerTop: Math.round(footer.top),
    pageScrolls: document.documentElement.scrollHeight > innerHeight,
  };
})()`);

const wingAndTitle = inPage(`(() => {
  const wing = [...document.querySelectorAll("header img")].find((image) => isShown(image) && !image.closest("a, picture")).getBoundingClientRect();
  const words = document.createRange();
  words.selectNodeContents([...document.querySelectorAll("header h1")].find(isShown));
  const lines = [...words.getClientRects()];
  return {
    wingMiddle: Math.round((wing.top + wing.bottom) / 2),
    titleTop: Math.round(Math.min(...lines.map((line) => line.top))),
    titleBottom: Math.round(Math.max(...lines.map((line) => line.bottom))),
    roomBesideTitle: Math.round(wing.left - Math.max(...lines.map((line) => line.right))),
  };
})()`);

const talkTimeCard = inPage(`(() => {
  const cards = [...document.querySelectorAll("aside section")].filter(isShown);
  const card = cards.find((one) => oneLine(one.innerText).includes(${JSON.stringify(TALK_TIME)}));
  const beside = cards[cards.indexOf(card) + 1];
  const heading = [...card.querySelectorAll("*")].find((one) => !one.children.length && oneLine(one.innerText) === ${JSON.stringify(TALK_TIME)}).getBoundingClientRect();
  const glass = card.querySelector("svg").getBoundingClientRect();
  const share = [...card.querySelectorAll("p")].find((one) => /^\\d+\\s?%$/.test(oneLine(one.innerText))).getBoundingClientRect();
  return {
    gapAboveHourglass: Math.round(glass.top - heading.bottom),
    shareBelowMiddle: Math.round((share.top + share.bottom) / 2 - (glass.top + glass.bottom) / 2),
    wider: Math.round(card.getBoundingClientRect().width - beside.getBoundingClientRect().width),
  };
})()`);

const valuesUnder = (titles) => inPage(`${JSON.stringify(titles)}.map((title) => {
  const heading = [...document.querySelectorAll("aside h2")].find((one) => isShown(one) && oneLine(one.innerText) === title);
  return Math.round(heading.nextElementSibling.getBoundingClientRect().top);
})`);

const exampleBoxes = inPage(`(() => {
  const examples = [...document.querySelectorAll("main q")].filter(isShown);
  const choice = [...examples[0].closest("section").querySelectorAll("button")].filter((button) => isShown(button) && !button.parentElement.querySelector("q"));
  const last = examples.at(-1).parentElement.getBoundingClientRect();
  return {
    sentences: examples.map((sentence) => oneLine(sentence.innerText).replace(/^[„“"]|[“”"]$/g, "")),
    bubbles: examples.map((sentence) => {
      const words = document.createRange();
      words.selectNodeContents(sentence);
      const lines = [...words.getClientRects()];
      const button = sentence.parentElement.querySelector("button").getBoundingClientRect();
      const textRight = Math.max(...lines.map(({ right }) => right));
      const textTop = Math.min(...lines.map(({ top }) => top));
      const textBottom = Math.max(...lines.map(({ bottom }) => bottom));
      const end = button.left >= textRight ? button.left : sentence.getBoundingClientRect().right;
      return {
        emptyRight: Math.round(end - textRight),
        textWidth: Math.round(textRight - Math.min(...lines.map(({ left }) => left))),
        height: Math.round(sentence.parentElement.getBoundingClientRect().height),
        filled: Math.round(Math.max(textBottom, button.bottom) - Math.min(textTop, button.top)),
      };
    }),
    lastHeight: Math.round(last.height),
    emptyBelow: Math.round(document.querySelector("footer").getBoundingClientRect().top - last.bottom),
    endsBesideChoice: Math.round(last.right - Math.max(...choice.map((button) => button.getBoundingClientRect().right))),
    pageScrolls: document.documentElement.scrollHeight > innerHeight,
  };
})()`);

const exampleLines = inPage(`(() => {
  const words = document.createRange();
  words.selectNodeContents([...document.querySelectorAll("main q")].find(isShown));
  return new Set([...words.getClientRects()].map((line) => Math.round(line.bottom))).size;
})()`);

const copyExample = (example) => `[...document.querySelectorAll("main q")].find((one) => one.checkVisibility() && one.innerText.includes(${JSON.stringify(example)})).parentElement.querySelector("button").click()`;

const { onResized, describePages } = resizablePages(async ({ size, lang, situation }) => {
  const tab = await openAccountTab({ size, lang, reply: having(situation) });
  await openPage(tab);
  return tab;
});

const onDashboard = (name, { shown, lang = "de", ...view }, check) =>
  onResized(name, { lang, ...view }, async (tab) => {
    await lookWhen(tab, `„${shown}“ steht da`, textIsShown(shown));
    await check(tab);
  });

function stackedIdeaTests() {
  for (const size of [MAC, LARGE_SCREEN, HALF_SCREEN]) {
    onDashboard(`${size.width} × ${size.height} px: Unter einem einzigen Anruf stehen die drei Ideen untereinander, die Köpfe abwechselnd links und rechts neben ihrer Sprechblase`, { size, shown: IDEAS[0], situation: "ein Anruf" }, async (tab) => {
      const { sentences, boxes, headSides } = await tab.evaluate(ideaBoxes);
      assert.deepEqual(sentences, IDEAS);
      const [first, second, third] = boxes;
      assert.ok(first.bottom <= second.top && second.bottom <= third.top, `Die Ideen stehen nicht untereinander: ${JSON.stringify(boxes)}`);
      assert.deepEqual(headSides, ["links", "rechts", "links"]);
    });
  }

  for (const [size, situation, under] of [
    [MAC, "ein Anruf", "einem Anruf"],
    [LARGE_SCREEN, "ein Anruf", "einem Anruf"],
    [WIDE_WINDOW, "drei Anrufe", "drei Anrufen"],
    [SMALL_NOTEBOOK, "ein Anruf", "einem Anruf"],
    [SMALL_NOTEBOOK, "zwei Anrufe mit zweizeiligem Anliegen", "zwei Anrufen mit zweizeiligem Anliegen"],
  ]) {
    onDashboard(`${size.width} × ${size.height} px: Die Ideen füllen den Platz unter ${under} bis zum Fuß, ohne dass die Seite scrollt`, { size, shown: IDEAS[0], situation }, async (tab) => {
      const { boxes, footerTop, pageScrolls } = await tab.evaluate(ideaBoxes);
      const last = boxes.at(-1);
      const emptyBelow = footerTop - last.bottom;
      const oneBubble = last.bottom - last.top;
      assert.ok(emptyBelow >= 0 && emptyBelow < oneBubble, `Unter der letzten Idee sind ${emptyBelow} px frei, eine Sprechblase ist ${oneBubble} px hoch`);
      assert.equal(pageScrolls, false, "Die Seite scrollt");
    });
  }
}

function halfScreenTests() {
  for (const size of [HALF_OF_A_MAC, UPRIGHT_TABLET]) {
    for (const lang of ["de", "en"]) {
      onDashboard(`${size.width} × ${size.height} px, ${lang}: Unter zwei Anrufen sind alle drei Ideen samt Knopf zum Kopieren ganz zu sehen, ohne zu scrollen`, { size, lang, shown: FIRST_IDEA[lang], situation: "zwei Anrufe" }, async (tab) => {
        const { boxes } = await tab.evaluate(ideaBoxes);
        assert.equal(boxes.length, IDEAS.length);
        assert.ok(boxes.at(-1).bottom <= size.height, `Die dritte Idee endet bei ${boxes.at(-1).bottom} px, das Fenster ist ${size.height} px hoch`);
      });
    }
  }

  for (const size of [HALF_OF_A_MAC, HALF_SCREEN]) {
    for (const lang of ["de", "en"]) {
      onDashboard(`${size.width} × ${size.height} px, ${lang}: Handynummer, Tarif und Umleitung stehen nebeneinander auf einer Höhe`, { size, lang, shown: NUMBER_SHOWN, situation: "ein Anruf, Handy verbunden" }, async (tab) => {
        const [phone, plan, forwarding] = await tab.evaluate(valuesUnder(NEIGHBOURS[lang]));
        assert.deepEqual({ plan, forwarding }, { plan: phone, forwarding: phone }, `Die Handynummer beginnt bei ${phone} px`);
      });
    }
  }

  onDashboard(`${UPRIGHT_TABLET.width} × ${UPRIGHT_TABLET.height} px: Ohne Anrufe steht der Beispielsatz in höchstens drei Zeilen in seiner Sprechblase`, { size: UPRIGHT_TABLET, shown: CONNECT_TITLE, situation: "kein Anruf" }, async (tab) => {
    const lines = await tab.evaluate(exampleLines);
    assert.ok(lines <= EXAMPLE_LINES, `Der Beispielsatz hat ${lines} Zeilen, höchstens ${EXAMPLE_LINES} sollen es sein`);
  });
}

function exampleTests() {
  for (const [size, expected] of [[WINDOW_BESIDE_ANOTHER, EXAMPLES], [HALF_OF_A_MAC, EXAMPLES], [MAC, EXAMPLES], [LARGE_SCREEN, EXAMPLES], [SMALL_NOTEBOOK, EXAMPLES.slice(0, FITTING_A_LOW_WINDOW)], [PHONE, EXAMPLES.slice(0, 1)]]) {
    onDashboard(`${size.width} × ${size.height} px: Ohne Anrufe stehen ${expected.length} Beispielsätze da, jeder in einer eigenen Sprechblase`, { size, shown: CONNECT_TITLE, situation: "kein Anruf" }, async (tab) => {
      const { sentences } = await tab.evaluate(exampleBoxes);
      assert.deepEqual(sentences, expected);
    });
  }

  for (const size of [WINDOW_BESIDE_ANOTHER, HALF_OF_A_MAC, MAC, LARGE_SCREEN, SMALL_NOTEBOOK]) {
    onDashboard(`${size.width} × ${size.height} px: Ohne Anrufe füllt jeder Beispielsatz seine Sprechblase: rechts bleibt weniger als die halbe Satzbreite frei, und sie ist höchstens doppelt so hoch wie Satz und Knopf`, { size, shown: CONNECT_TITLE, situation: "kein Anruf" }, async (tab) => {
      const { bubbles } = await tab.evaluate(exampleBoxes);
      for (const { emptyRight, textWidth, height, filled } of bubbles) {
        assert.ok(emptyRight < textWidth * HALF, `Rechts vom Satz sind ${emptyRight} px frei, er ist ${textWidth} px breit`);
        assert.ok(height * HALF <= filled, `Die Sprechblase ist ${height} px hoch, Satz und Knopf brauchen ${filled} px`);
      }
    });
  }

  for (const size of [MAC, LARGE_SCREEN, SMALL_NOTEBOOK]) {
    onDashboard(`${size.width} × ${size.height} px: Ohne Anrufe reichen die Beispielsätze bis vor den Fuß und enden rechts mit der Wahl darüber, ohne dass die Seite scrollt`, { size, shown: CONNECT_TITLE, situation: "kein Anruf" }, async (tab) => {
      const { lastHeight, emptyBelow, endsBesideChoice, pageScrolls } = await tab.evaluate(exampleBoxes);
      assert.ok(emptyBelow >= 0 && emptyBelow < lastHeight, `Unter der letzten Sprechblase sind ${emptyBelow} px frei, sie ist ${lastHeight} px hoch`);
      assert.equal(endsBesideChoice, 0, `Die Sprechblasen enden ${endsBesideChoice} px neben der Wahl`);
      assert.equal(pageScrolls, false, "Die Seite scrollt");
    });
  }

  for (const [size, example] of [[PHONE, EXAMPLES[0]], [MAC, EXAMPLES[0]], [MAC, EXAMPLES[1]], [MAC, EXAMPLES[2]]]) {
    test(`${size.width} px: Ohne Anrufe legt „${COPY}“ neben „${example}“ genau diesen Satz in die Zwischenablage und sagt, was damit zu tun ist`, async () => {
      await withTab({ size, reply: having("kein Anruf"), beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
        await openPage(tab);
        await lookWhen(tab, `„${CONNECT_TITLE}“ steht da`, textIsShown(CONNECT_TITLE));
        await tab.evaluate(copyExample(example));
        await tab.until("Die Seite sagt, dass der Satz in der Zwischenablage liegt", `document.body.textContent.includes(${JSON.stringify(COPIED_HINT)})`);
        assert.deepEqual(await tab.evaluate("window.__kopiert"), [example]);
      });
    });
  }
}

function wingTests() {
  for (const size of [SMALL_NOTEBOOK, MAC, LARGE_SCREEN]) {
    for (const [title, situation] of Object.entries(TITLES)) {
      onDashboard(`${size.width} × ${size.height} px: Der Flügel schwebt auf Höhe von „${title}“ rechts daneben und berührt die Überschrift nicht`, { size, shown: title.split(" ").at(-1), situation }, async (tab) => {
        const { wingMiddle, titleTop, titleBottom, roomBesideTitle } = await tab.evaluate(wingAndTitle);
        assert.ok(wingMiddle > titleTop && wingMiddle < titleBottom, `Die Mitte des Flügels liegt bei ${wingMiddle} px, die Überschrift reicht von ${titleTop} bis ${titleBottom} px`);
        assert.ok(roomBesideTitle >= BREATHING_ROOM_PX, `Zwischen Überschrift und Flügel sind ${roomBesideTitle} px, mindestens ${BREATHING_ROOM_PX} px sollen es sein`);
      });
    }
  }
}

function talkTimeTests() {
  for (const [size, left] of [[TALL_PHONE, HALF_LEFT], [PHONE, HALF_LEFT], [TALL_PHONE, INCLUDED], [PHONE, INCLUDED]]) {
    onDashboard(`${size.width} × ${size.height} px, ${left} % übrig: Die Sanduhr beginnt gleich unter „${TALK_TIME}“, die Zahl steht auf ihrer halben Höhe, und die Karte ist so breit wie die daneben`, { size, shown: NUMBER_SHOWN, situation: `${left} % übrig` }, async (tab) => {
      const { gapAboveHourglass, shareBelowMiddle, wider } = await tab.evaluate(talkTimeCard);
      assert.ok(gapAboveHourglass <= HEADING_TO_HOURGLASS_PX, `Zwischen Überschrift und Sanduhr sind ${gapAboveHourglass} px frei, höchstens ${HEADING_TO_HOURGLASS_PX} px sollen es sein`);
      assert.ok(Math.abs(shareBelowMiddle) <= ALIGNED_PX, `Die Zahl steht ${shareBelowMiddle} px unter der Mitte der Sanduhr, höchstens ${ALIGNED_PX} px Abweichung sollen es sein`);
      assert.equal(wider, 0, "Die Karte mit der Gesprächszeit ist breiter als die Karte daneben");
    });
  }
}

describe("Neuer Kundenbereich /app: Sprechblasen, Flügel und Gesprächszeit füllen ihren Platz", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  stackedIdeaTests();
  halfScreenTests();
  exampleTests();
  wingTests();
  talkTimeTests();
  describePages();
});
