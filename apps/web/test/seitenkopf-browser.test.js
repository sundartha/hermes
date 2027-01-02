import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { resizablePages } from "./gemeinsame-seite.js";
import { clickByText, findChrome, isShown, NO_ANSWER, serveSite, startBrowser, statusExpectedAt, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const SAME_LINE_PX = 1;
const ROUNDING_PX = 0.5;
const HALF = 2;

const SIZES = [
  { width: 1800, height: 1000 },
  { width: 1440, height: 815 },
  { width: 1280, height: 720 },
  { width: 900, height: 815 },
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 402, height: 714 },
  { width: 375, height: 553 },
  { width: 874, height: 402 },
];

const SIDE_BY_SIDE_FROM_PX = 1000;
const WIDE_SIZES = SIZES.filter(({ width }) => width >= SIDE_BY_SIDE_FROM_PX);
const NARROW_SIZES = SIZES.filter(({ width }) => width < SIDE_BY_SIDE_FROM_PX);

const LEGAL_PAGES = [
  { path: "/impressum", browserLanguage: "de-DE", heading: "Impressum" },
  { path: "/impressum", browserLanguage: "en-US", heading: "Imprint" },
  { path: "/datenschutz", browserLanguage: "de-DE", heading: "Datenschutz" },
  { path: "/datenschutz", browserLanguage: "en-US", heading: "Privacy" },
  { path: "/agb", browserLanguage: "de-DE", heading: "Allgemeine Geschäftsbedingungen" },
  { path: "/agb", browserLanguage: "en-US", heading: "General Terms and Conditions" },
];

const HERMES_DRAWING = "die Zeichnung von Hermes";
const SUBPAGES = [
  {
    path: "/kuendigen",
    motif: "gast-caesar.webp",
    de: { heading: "Verträge kündigen", goldenLine: "So beendest du deinen Hermes-Vertrag" },
    en: { heading: "Cancel contracts", goldenLine: "How to end your Hermes contract" },
  },
  {
    path: "/widerruf",
    motif: "gast-aphrodite.webp",
    de: { heading: "Vertrag widerrufen", goldenLine: "Drei Angaben genügen" },
    en: { heading: "Withdraw from contract", goldenLine: "Three details are all we need" },
  },
  {
    path: "/widerruf/rueckgaengig",
    motif: "gast-socrates.webp",
    de: { heading: "Widerruf rückgängig machen", goldenLine: "Schön, dass du bleiben möchtest" },
    en: { heading: "Undo withdrawal", goldenLine: "Glad you want to stay" },
  },
  {
    path: "/support",
    motif: HERMES_DRAWING,
    de: { heading: "Wie können wir helfen?", goldenLine: "Antworten zu Anrufen, Daten und Vertrag" },
    en: { heading: "How can we help?", goldenLine: "Answers about calls, data and your contract" },
  },
  {
    path: UNKNOWN_ADDRESS,
    motif: "gast-alexander.webp",
    de: { heading: "Seite nicht gefunden.", goldenLine: "So weit kam nicht einmal Alexander" },
    en: { heading: "Page not found.", goldenLine: "Not even Alexander made it this far" },
  },
];
const LANGUAGES = [
  { lang: "de", browserLanguage: "de-DE" },
  { lang: "en", browserLanguage: "en-US" },
];
const DESKTOP = { width: 1440, height: 815 };

const PAGES_IN_COLUMNS = ["/kuendigen", "/support"];
const WITHDRAWAL_FIELDS = {
  "de-DE": ["Name", "Angabe zum Vertrag (z. B. dein Tarif)", "E-Mail-Adresse"],
  "en-US": ["Name", "Contract details (e.g. your plan)", "Email address"],
};
const SENTENCE_BESIDE_BUTTON = [
  { path: "/widerruf/rueckgaengig", browserLanguage: "de-DE", button: "Widerruf rückgängig machen" },
  { path: "/widerruf/rueckgaengig", browserLanguage: "en-US", button: "Undo withdrawal" },
];

const UNKNOWN_ADDRESS_BUTTONS = [
  { browserLanguage: "de-DE", button: "Zur Startseite" },
  { browserLanguage: "en-US", button: "To the homepage" },
];
const WITHDRAW = { path: "/widerruf", button: "Widerruf bestätigen", sending: "Dein Widerruf wird gesendet …" };
const UNDO = { path: "/widerruf/rueckgaengig#schluessel=41.erfunden", button: "Widerruf rückgängig machen", sending: "Deine Anfrage wird gesendet …" };
const TYPED = ["Erika Beispiel", "Hermes Starter", "erika@example.com"];
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_SERVICE_UNAVAILABLE = 503;
const DIRECTLY_BELOW_PX = 64;
const reply = (status, body) => ({ status, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" }, body: JSON.stringify(body) });
const ANSWERS_THAT_END_IT = [
  { ...WITHDRAW, situation: "Ist der Widerruf angenommen", answer: reply(HTTP_OK, { receivedAt: "24. Dezember 2026, 15:10 Uhr (deutsche Zeit)", confirmationSent: true }), says: "Dein Widerruf ist eingegangen." },
  { ...UNDO, situation: "Ist der Widerruf rückgängig gemacht", answer: reply(HTTP_OK, { status: "undone" }), says: "Dieser Widerruf ist rückgängig gemacht." },
  { ...UNDO, situation: "Ist das Abo schon beendet", answer: reply(HTTP_CONFLICT, { error: "already_ended" }), says: "Dein Abo ist schon beendet." },
  { ...UNDO, situation: "Ist der Link ungültig", answer: reply(HTTP_NOT_FOUND, { error: "not_found" }), says: "Dieser Link ist ungültig." },
];
const ANSWERS_TO_TRY_AGAIN = [
  { ...WITHDRAW, situation: "Lehnt der Server den Widerruf ab", answer: reply(HTTP_BAD_REQUEST, { error: "invalid_input" }), says: "Dein Widerruf wurde nicht angenommen." },
  { ...WITHDRAW, situation: "Ist unklar, ob der Widerruf ankam", answer: NO_ANSWER, says: "Wir haben keine Bestätigung bekommen." },
  { ...UNDO, situation: "Ist der Dienst zum Zurücknehmen nicht erreichbar", answer: reply(HTTP_SERVICE_UNAVAILABLE, { error: "not_saved" }), says: "Das ist gerade nicht möglich." },
];

const QUESTION_OPEN = "Cookie-Frage offen";
const QUESTION_ANSWERED = "Cookie-Frage beantwortet";
const NECESSARY_ONLY = { "de-DE": "Nur notwendige", "en-US": "Necessary only" };
const COOKIE_QUESTION_SHOWN = `(${isShown})(document.querySelector("[data-consent-root]"))`;

const LOGO_AND_HEADING = `(() => {
  const isShown = ${isShown};
  const logo = [...document.querySelectorAll("header a:has(img)")].find(isShown);
  const heading = [...document.querySelectorAll("main h1")].find(isShown);
  const letters = document.createRange();
  letters.selectNodeContents(heading);
  return { heading: heading.innerText.trim(), logoLeft: logo.getBoundingClientRect().left, headingLeft: letters.getBoundingClientRect().left };
})()`;
const BAND = `[...document.querySelector("main").children].find((part) => part.querySelector("h1"))`;

function linesOf(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const lines = [];
  while (walker.nextNode()) {
    const { data, parentElement } = walker.currentNode;
    if (!isShown(parentElement)) continue;
    const lineHeight = parseFloat(getComputedStyle(parentElement).lineHeight);
    for (const { 0: word, index } of data.matchAll(/\S+/g)) {
      const letters = document.createRange();
      letters.setStart(walker.currentNode, index);
      letters.setEnd(walker.currentNode, index + word.length);
      for (const { left, right, top, bottom } of letters.getClientRects()) {
        const middle = (top + bottom) / HALF;
        const sameLine = lines.find((line) => line.parentElement === parentElement && Math.abs(line.middle - middle) < 1);
        if (sameLine) Object.assign(sameLine, { words: [...sameLine.words, word], right });
        else lines.push({ parentElement, middle, words: [word], left, right, top: middle - lineHeight / HALF, bottom: middle + lineHeight / HALF });
      }
    }
  }
  return lines.map(({ parentElement, words, left, right, top, bottom }) => ({ text: words.join(" "), inHeading: Boolean(parentElement.closest("h1")), words: words.length, left, right, top, bottom }));
}

function pictureIn(element) {
  if (element.localName === "svg") return { name: HERMES_DRAWING };
  const source = element.localName === "img" ? element.currentSrc : /url\("(?!data:)([^"]+)"\)/.exec(getComputedStyle(element).backgroundImage)?.[1];
  return source && { name: source.split("/").at(-1), source };
}

async function isLoaded({ source }) {
  if (!source) return true;
  const image = new Image();
  image.src = source;
  return image.decode().then(() => true, () => false);
}

function lookAtPage(band) {
  const logo = [...document.querySelectorAll("header a:has(img)")].find(isShown);
  const inBand = linesOf(band);
  const belowBand = [...document.querySelector("main").children].filter((part) => part !== band);
  const shown = [...band.querySelectorAll("*")].filter(isShown);
  const pictures = shown.filter(pictureIn).map((element) => ({ ...pictureIn(element), box: element.getBoundingClientRect().toJSON() }));
  return Promise.all(pictures.map(async (picture) => ({ ...picture, loaded: await isLoaded(picture) }))).then((motifs) => ({
    scrolled: scrollY,
    windowHeight: innerHeight,
    logoLeft: logo.getBoundingClientRect().left,
    band: band.getBoundingClientRect().toJSON(),
    heading: inBand.filter(({ inHeading }) => inHeading),
    goldenLine: inBand.filter(({ inHeading }) => !inHeading),
    content: belowBand.flatMap(linesOf),
    motifs,
  }));
}

function firstField() {
  const field = [...document.querySelectorAll("main input")].find(isShown);
  const [label] = field.labels;
  const { top } = label.getBoundingClientRect();
  const { bottom } = field.getBoundingClientRect();
  return { name: label.innerText.trim(), top, bottom, windowHeight: innerHeight };
}

const displayOf = (element) => getComputedStyle(element).display;

function blockAround(element) {
  const parents = [];
  for (let parent = element; parent; parent = parent.parentElement) parents.push(parent);
  const outermostInline = parents.findLastIndex((parent) => displayOf(parent).startsWith("inline"));
  return parents.slice(outermostInline + 1).find((parent) => displayOf(parent) !== "contents");
}

function contentBlocks(band) {
  const main = document.querySelector("main");
  const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  const blocks = new Set();
  while (walker.nextNode()) {
    const { data, parentElement } = walker.currentNode;
    if (!data.trim() || band.contains(parentElement) || !isShown(parentElement)) continue;
    blocks.add(blockAround(parentElement));
  }
  return [...blocks].flatMap((block) => {
    const text = block.innerText.trim();
    return [...block.getClientRects()].map((box) => ({ text, ...box.toJSON() }));
  });
}

function labelOf(field) {
  const [label] = field.labels;
  return label.innerText.trim();
}

function contentPlaces(band) {
  const logo = [...document.querySelectorAll("header a:has(img)")].find(isShown);
  const { left: headLeft } = logo.getBoundingClientRect();
  const main = document.querySelector("main");
  const placeOf = (element, text) => ({ text, ...element.getBoundingClientRect().toJSON() });
  const named = (selector) => [...main.querySelectorAll(selector)].filter((element) => isShown(element) && !band.contains(element));
  return {
    headLeft,
    headRight: document.documentElement.clientWidth - headLeft,
    blocks: contentBlocks(band),
    fields: named("input").map((field) => placeOf(field, labelOf(field))),
    buttons: named("button, a").map((button) => placeOf(button, button.innerText.trim())),
    focused: document.activeElement.innerText,
  };
}

const inPage = (call) => `(() => {
  const HALF = ${HALF};
  const HERMES_DRAWING = ${JSON.stringify(HERMES_DRAWING)};
  const displayOf = ${displayOf};
  ${[isShown, linesOf, pictureIn, isLoaded, lookAtPage, firstField, blockAround, contentBlocks, labelOf, contentPlaces].map(String).join("\n")}
  return ${call};
})()`;
const PAGE_LOOK = inPage(`lookAtPage(${BAND})`);
const FIRST_FIELD_PLACE = inPage("firstField()");

const CONTENT_PLACES = inPage(`contentPlaces(${BAND})`);

const textOf = (lines) => lines.map(({ text }) => text).join(" ");
const sidesOf = ({ left, top, right, bottom }) => `links ${left}, oben ${top}, rechts ${right}, unten ${bottom}`;
const isInside = (inner, outer) => inner.left >= outer.left - ROUNDING_PX && inner.right <= outer.right + ROUNDING_PX && inner.top >= outer.top - ROUNDING_PX && inner.bottom <= outer.bottom + ROUNDING_PX;
const isOnSameLine = (one, other) => Math.abs(one - other) <= SAME_LINE_PX;
const isBeside = (left, right) => left.right <= right.left && left.top < right.bottom && right.top < left.bottom;
const isCovering = (one, other) => one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;

async function answerCookieQuestion(tab, browserLanguage) {
  const label = NECESSARY_ONLY[browserLanguage];
  assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", label)), `In der Cookie-Frage fehlt der Knopf „${label}“`);
  await tab.until("Die Cookie-Frage ist weg", `!${COOKIE_QUESTION_SHOWN}`);
  await tab.settle();
}

const SIDEWAYS_PX = "document.documentElement.scrollWidth - document.documentElement.clientWidth";

function sizeTests(onResized, { opened, motif, heading, goldenLine }) {
  const { path, browserLanguage } = opened;
  for (const size of SIZES) {
    const where = `Auf ${path} bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage},`;

    onResized(`${where} beginnen Logo, Überschrift, goldene Zeile und Inhalt auf derselben Linie`, { ...opened, size }, async (tab) => {
      const seen = await tab.evaluate(PAGE_LOOK);
      assert.equal(textOf(seen.goldenLine), goldenLine, "Goldene Zeile");
      const starts = { Überschrift: seen.heading[0].left, "goldene Zeile": seen.goldenLine[0].left, Inhalt: seen.content[0].left };
      const offLine = Object.entries(starts).filter(([, left]) => Math.abs(left - seen.logoLeft) > SAME_LINE_PX);
      assert.deepEqual(offLine, [], `Das Logo beginnt bei ${seen.logoLeft} px. Mehr als ${SAME_LINE_PX} px daneben beginnen`);
    });

    onResized(`${where} steht das Motiv ${motif} geladen und ganz im Kopf und überdeckt keinen Text`, { ...opened, size }, async (tab) => {
      const seen = await tab.evaluate(PAGE_LOOK);
      assert.deepEqual(seen.motifs.map(({ name, loaded }) => ({ name, loaded })), [{ name: motif, loaded: true }], "Bilder im Kopf");
      const [{ box }] = seen.motifs;
      assert.ok(isInside(box, seen.band), `Das Motiv (${sidesOf(box)}) ragt aus dem Kopf (${sidesOf(seen.band)})`);
      const covered = [...seen.heading, ...seen.goldenLine].filter((line) => isCovering(box, line)).map((line) => `„${line.text}“ (${sidesOf(line)})`);
      assert.deepEqual(covered, [], `Das Motiv (${sidesOf(box)}) überdeckt`);
    });

    onResized(`${where} steht kein Wort der Überschrift allein in der letzten Zeile`, { ...opened, size }, async (tab) => {
      const { heading: lines } = await tab.evaluate(PAGE_LOOK);
      assert.equal(textOf(lines), heading, "Überschrift der Seite");
      assert.ok(lines.length === 1 || lines.at(-1).words > 1, `Die Überschrift bricht so um: ${lines.map(({ text }) => text).join(" / ")}`);
    });

    onResized(`${where} lässt sich die Seite nicht seitlich rollen`, { ...opened, size }, async (tab) => {
      assert.equal(await tab.evaluate(SIDEWAYS_PX), 0, "So viele px lässt sich die Seite seitlich schieben");
    });

    for (const situation of [QUESTION_OPEN, QUESTION_ANSWERED]) {
      onResized(`${where} ${situation}, ist die erste Textzeile des Inhalts ohne Rollen ganz zu sehen`, { ...opened, situation, size }, async (tab) => {
        const { scrolled, windowHeight, content: [first] } = await tab.evaluate(PAGE_LOOK);
        assert.equal(scrolled, 0, "So weit ist die Seite gerollt");
        assert.ok(first.top >= 0 && first.bottom <= windowHeight, `„${first.text}“ steht von ${first.top} bis ${first.bottom} px, das Fenster ist ${windowHeight} px hoch`);
      });
    }
  }
}

function wideTests(onResized) {
  for (const { browserLanguage, button: label } of UNKNOWN_ADDRESS_BUTTONS) {
    for (const size of WIDE_SIZES) {
      onResized(`Auf ${UNKNOWN_ADDRESS} bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage}, steht „${label}“ unter den Sätzen`, { path: UNKNOWN_ADDRESS, browserLanguage, situation: QUESTION_ANSWERED, size }, async (tab) => {
        const { blocks: [sentence], buttons } = await tab.evaluate(CONTENT_PLACES);
        const button = buttons.find(({ text }) => text === label);
        assert.ok(!isBeside(sentence, button) && isOnSameLine(button.left, sentence.left), `„${label}“ (${sidesOf(button)}) steht nicht unter „${sentence.text}“ (${sidesOf(sentence)})`);
      });
    }
  }

  for (const { browserLanguage } of LANGUAGES) {
    for (const size of WIDE_SIZES) {
      const at = `bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage},`;
      const opened = { browserLanguage, situation: QUESTION_ANSWERED, size };

      for (const path of PAGES_IN_COLUMNS) {
        onResized(`Auf ${path} ${at} steht der Text in Spalten, und die rechte endet auf der rechten Kante des Kopfs`, { ...opened, path }, async (tab) => {
          const { headLeft, headRight, blocks } = await tab.evaluate(CONTENT_PLACES);
          const columnLeft = Math.max(...blocks.map(({ left }) => left));
          const columnRight = Math.max(...blocks.filter(({ left }) => isOnSameLine(left, columnLeft)).map(({ right }) => right));
          assert.ok(columnLeft > headLeft + SAME_LINE_PX, `Aller Text steht in einer einzigen Spalte ab ${columnLeft} px, rechts daneben steht nichts`);
          assert.ok(isOnSameLine(columnRight, headRight), `Die rechte Spalte endet bei ${columnRight} px, der Kopf bei ${headRight} px`);
        });
      }

      onResized(`Auf /widerruf ${at} steht der Einleitungssatz links neben dem Formular`, { ...opened, path: "/widerruf" }, async (tab) => {
        const { blocks: [sentence], fields: [first] } = await tab.evaluate(CONTENT_PLACES);
        assert.ok(isBeside(sentence, first), `„${sentence.text}“ (${sidesOf(sentence)}) steht nicht links neben dem Feld „${first.text}“ (${sidesOf(first)})`);
      });

      onResized(`Auf /widerruf ${at} stehen Name, Vertrag und E-Mail-Adresse untereinander und enden auf der rechten Kante des Kopfs`, { ...opened, path: "/widerruf" }, async (tab) => {
        const { headRight, fields } = await tab.evaluate(CONTENT_PLACES);
        const fromTop = fields.toSorted((one, other) => one.top - other.top);
        assert.deepEqual(fromTop.map(({ text }) => text), WITHDRAWAL_FIELDS[browserLanguage], "Felder von oben nach unten");
        const misplaced = fields.filter(({ left, right }) => !isOnSameLine(left, fields[0].left) || !isOnSameLine(right, headRight));
        assert.deepEqual(misplaced.map((field) => `„${field.text}“ (${sidesOf(field)})`), [], `Der Kopf endet bei ${headRight} px, das erste Feld beginnt bei ${fields[0].left} px. Daneben liegen`);
      });
    }
  }

  for (const { path, browserLanguage, button: label } of SENTENCE_BESIDE_BUTTON) {
    for (const size of WIDE_SIZES) {
      onResized(`Auf ${path} bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage}, steht „${label}“ rechts neben dem Satz`, { path, browserLanguage, situation: QUESTION_ANSWERED, size }, async (tab) => {
        const { blocks: [sentence], buttons } = await tab.evaluate(CONTENT_PLACES);
        const button = buttons.find(({ text }) => text === label);
        assert.ok(isBeside(sentence, button), `„${label}“ (${sidesOf(button)}) steht nicht rechts neben „${sentence.text}“ (${sidesOf(sentence)})`);
      });
    }
  }
}

function narrowTests(onResized) {
  for (const { path } of SUBPAGES) {
    for (const { browserLanguage } of LANGUAGES) {
      for (const size of NARROW_SIZES) {
        onResized(`Auf ${path} bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage}, steht der Inhalt untereinander und reicht von Kante zu Kante`, { path, browserLanguage, situation: QUESTION_ANSWERED, size }, async (tab) => {
          const { headLeft, headRight, blocks, fields } = await tab.evaluate(CONTENT_PLACES);
          const narrower = [...blocks, ...fields].filter(({ left, right }) => !isOnSameLine(left, headLeft) || !isOnSameLine(right, headRight));
          assert.deepEqual(narrower.map((part) => `„${part.text}“ (${sidesOf(part)})`), [], `Der Kopf reicht von ${headLeft} bis ${headRight} px. Andere Kanten haben`);
        });
      }
    }
  }
}

function assertDirectlyBelow(message, sendButton) {
  const where = `„${message.text}“ (${sidesOf(message)}), Knopf „${sendButton.text}“ (${sidesOf(sendButton)})`;
  assert.ok(isOnSameLine(message.left, sendButton.left), `Die Meldung beginnt nicht auf der linken Kante des Knopfs: ${where}`);
  const below = message.top - sendButton.bottom;
  assert.ok(below >= 0 && below <= DIRECTLY_BELOW_PX, `Die Meldung steht ${below} px unter dem Knopf statt 0 bis ${DIRECTLY_BELOW_PX}: ${where}`);
}

function answerTests(currentBrowser) {
  async function afterSending({ path, button, answer, shows }, check) {
    const answerToWithdrawal = ({ url, method }) => (method === "POST" && new URL(url).pathname.startsWith("/api/widerruf") ? answer : null);
    const tab = await currentBrowser().openTab({ ...DESKTOP, browserLanguage: "de-DE", reducedMotion: true, answer: answerToWithdrawal });
    try {
      assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
      await answerCookieQuestion(tab, "de-DE");
      await tab.evaluate(`document.querySelectorAll("main input:not([type=hidden])").forEach((field, index) => { field.value = ${JSON.stringify(TYPED)}[index]; })`);
      assert.ok(await tab.evaluate(clickByText("main button", button)), `Auf der Seite fehlt der Knopf „${button}“`);
      await tab.until(`Auf der Seite steht „${shows}“`, `document.querySelector("main").innerText.includes(${JSON.stringify(shows)})`);
      await tab.settle();
      const places = await tab.evaluate(CONTENT_PLACES);
      await check({ ...places, message: places.blocks.find(({ text }) => text.startsWith(shows)), sendButton: places.buttons.find(({ text }) => text === button) });
    } finally {
      await tab.close();
    }
  }

  for (const { situation, says, ...sent } of ANSWERS_THAT_END_IT) {
    test(`${situation}, steht das Ergebnis am Rechner links auf der Linie der Überschrift und hat den Fokus`, () =>
      afterSending({ ...sent, shows: says }, ({ headLeft, blocks, message, sendButton, focused }) => {
        assert.equal(sendButton, undefined, "Der Knopf ist noch da");
        assert.equal(blocks[0].text, message.text, "Erster Text im Inhalt");
        assert.ok(isOnSameLine(message.left, headLeft), `„${message.text}“ beginnt bei ${message.left} px, die Überschrift bei ${headLeft} px`);
        assert.ok(focused.startsWith(says), `Den Fokus hat „${focused}“`);
      }));
  }

  for (const { situation, says, ...sent } of ANSWERS_TO_TRY_AGAIN) {
    test(`${situation}, steht die Meldung am Rechner direkt unter dem Knopf, beginnt auf dessen linker Kante und hat den Fokus`, () =>
      afterSending({ ...sent, shows: says }, ({ message, sendButton, focused }) => {
        assertDirectlyBelow(message, sendButton);
        assert.ok(focused.startsWith(says), `Den Fokus hat „${focused}“`);
      }));
  }

  for (const { path, button, sending } of [WITHDRAW, UNDO]) {
    test(`Solange am Rechner nach „${button}“ noch keine Antwort da ist, steht „${sending}“ direkt unter dem Knopf`, () =>
      afterSending({ path, button, answer: new Promise(() => {}), shows: sending }, ({ message, sendButton }) => assertDirectlyBelow(message, sendButton)));
  }
}

describe("Seitenkopf: Logo, Überschrift und Inhalt stehen auf einer Linie, das Motiv im Kopf", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = builtSite();
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  const { onResized, describePages } = resizablePages(async ({ path, size, browserLanguage, situation }) => {
    const tab = await browser.openTab({ ...size, browserLanguage, reducedMotion: true });
    assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
    assert.equal(await tab.evaluate(COOKIE_QUESTION_SHOWN), true, "Die Cookie-Frage ist beim ersten Besuch nicht zu sehen");
    if (situation === QUESTION_ANSWERED) await answerCookieQuestion(tab, browserLanguage);
    return tab;
  });

  for (const { path, browserLanguage, heading } of LEGAL_PAGES) {
    for (const size of SIZES) {
      const where = `Auf ${path} bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage},`;

      onResized(`${where} beginnt die Überschrift „${heading}“ auf derselben Linie wie das Logo`, { path, browserLanguage, size }, async (tab) => {
        const seen = await tab.evaluate(LOGO_AND_HEADING);
        assert.equal(seen.heading, heading, "Überschrift der Seite");
        const apart = Math.abs(seen.headingLeft - seen.logoLeft);
        assert.ok(apart <= SAME_LINE_PX, `Das Logo beginnt bei ${seen.logoLeft} px, die Überschrift bei ${seen.headingLeft} px. Erlaubt ist höchstens ${SAME_LINE_PX} px Unterschied`);
      });

      onResized(`${where} lässt sich die Seite nicht seitlich rollen`, { path, browserLanguage, size }, async (tab) => {
        assert.equal(await tab.evaluate(SIDEWAYS_PX), 0, "So viele px lässt sich die Seite seitlich schieben");
      });
    }
  }

  for (const { path, motif, ...wording } of SUBPAGES) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      const { heading, goldenLine } = wording[lang];
      const opened = { path, browserLanguage, situation: QUESTION_ANSWERED };

      onResized(`Auf ${path}, Browser spricht ${browserLanguage}, steht unter der Überschrift „${heading}“ die Zeile „${goldenLine}“`, { ...opened, size: DESKTOP }, async (tab) => {
        const seen = await tab.evaluate(PAGE_LOOK);
        assert.deepEqual({ heading: textOf(seen.heading), below: textOf(seen.goldenLine) }, { heading, below: goldenLine });
        assert.ok(seen.goldenLine[0].top >= seen.heading.at(-1).bottom - SAME_LINE_PX, `Die Zeile beginnt bei ${seen.goldenLine[0].top} px, die Überschrift endet erst bei ${seen.heading.at(-1).bottom} px`);
      });

      onResized(`Auf ${path}, Browser spricht ${browserLanguage}, liest ein Bildschirmleser vom Kopf nur Überschrift und goldene Zeile, kein Bild`, { ...opened, size: DESKTOP }, async (tab) => {
        const spoken = await tab.readAloud(BAND);
        assert.deepEqual(spoken.filter(({ role }) => role === "StaticText").map(({ name }) => name), [heading, goldenLine], "Vorgelesener Text");
        assert.deepEqual(spoken.filter(({ role }) => /image|img|svg|graphic/i.test(role)), [], "Vorgelesene Bilder");
      });

      sizeTests(onResized, { opened, motif, heading, goldenLine });
    }

    test(`Schaltet jemand ${path} von DE auf EN und zurück, wechselt die goldene Zeile mit`, async () => {
      const tab = await browser.openTab({ ...DESKTOP, browserLanguage: "de-DE", reducedMotion: true });
      const goldenLineAfter = async (button) => {
        assert.ok(await tab.evaluate(clickByText("footer button", button)), `Im Fuß fehlt der Knopf „${button}“`);
        await tab.settle();
        return textOf((await tab.evaluate(PAGE_LOOK)).goldenLine);
      };
      try {
        assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
        assert.equal(await goldenLineAfter("EN"), wording.en.goldenLine, "Nach dem Klick auf EN");
        assert.equal(await goldenLineAfter("DE"), wording.de.goldenLine, "Nach dem Klick auf DE");
      } finally {
        await tab.close();
      }
    });
  }

  for (const { browserLanguage } of LANGUAGES) {
    for (const size of SIZES) {
      onResized(`Auf /widerruf bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage}, ist das erste Feld samt Beschriftung ohne Rollen ganz zu sehen, sobald die Cookie-Frage beantwortet ist`, { path: "/widerruf", browserLanguage, situation: QUESTION_ANSWERED, size }, async (tab) => {
        const { name, top, bottom, windowHeight } = await tab.evaluate(FIRST_FIELD_PLACE);
        assert.equal(name, "Name", "Beschriftung des ersten Felds");
        assert.ok(top >= 0 && bottom <= windowHeight, `Das Feld samt Beschriftung steht von ${top} bis ${bottom} px, das Fenster ist ${windowHeight} px hoch`);
      });
    }
  }

  wideTests(onResized);
  narrowTests(onResized);

  answerTests(() => browser);

  describePages();
});
