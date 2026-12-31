import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { assertOnlyTheThreeSteps, everyLine, undrawnWords, WORDS } from "./ablauf-im-browser.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { assertClean, clickByText, FAST_ANIMATIONS, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { ASSISTANT_OF_LOGO, assistantInHeadline, CALLER_FUNCTIONS, FULLY_SHOWN, letCallsPass, opacityOf, untilFirstRing } from "./startbildschirm-im-browser.js";
import {
  assertNothingForbidden, assertOnlyLanguage, assertReadable, chooseLanguage, DESKTOP_VERSION, HALF, inPage, inScope, scrollThrough, TURNING_FUNCTIONS, wrongAboutWingInCorner,
} from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const ROUNDING_PX = 1;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const TABLET = Object.freeze({ width: 768, height: 1024 });
const WIDEST_WITH_TALL_PICTURE = Object.freeze({ width: 1000, height: 800 });
const NARROWEST_WITH_WIDE_PICTURE = Object.freeze({ width: 1001, height: 800 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390 });
const HALF_WINDOW = Object.freeze({ width: 740, height: 990 });
const SIZES = [{ width: 560, height: 800 }, HALF_WINDOW, TABLET, { width: 1093, height: 945 }, { width: 1024, height: 768 }, { width: 1200, height: 945 }, LAPTOP, { width: 1366, height: 650 }, { width: 1920, height: 1080 }];
const TALL = "hoch: Die Taverne antwortet unter dem Auftrag";
const WIDE = "quer: Die Taverne antwortet rechts vom Auftrag";
const WIDEST_UPRIGHT_RATIO = 1.25;
const pictureAt = ({ width, height }) => (width < NARROWEST_WITH_WIDE_PICTURE.width || width / height <= WIDEST_UPRIGHT_RATIO ? TALL : WIDE);

const SECTION = `${DESKTOP_VERSION} [data-anker="loslegen"]`;
const STORY_RUNS = `document.querySelector('${SECTION} figure').getAnimations({ subtree: true }).length > 0`;
const TAVERN_HAS_PROMISED_MS = 7400;
const NOTE_STOPS = [["chat", "400"], ["Hermes", "2100"], ["Taverne", "4800"], ["Hermes", "7200"], ["chat", "9000"]];
const BARELY_SHOWN = 0.1;
const SAME_IN_BOTH_LANGUAGES = ["Hermes"];
const CALLERS_IN_WIDE_PICTURE = ["Claude", "ChatGPT", "Gemini", "Muse", "Claude"];
const CALLERS_IN_TALL_PICTURE = ["ChatGPT", "Gemini"];
const FINISHED = Object.freeze({ task: true, call: false, promise: true, summary: true });

const READING_DIRECTION = Object.freeze({
  en: { [TALL]: "From top to bottom", [WIDE]: "From left to right" },
  de: { [TALL]: "Von oben nach unten", [WIDE]: "Von links nach rechts" },
});

function sentencesOf(lang) {
  const { task, promise, summary } = WORDS[lang];
  return { task: task.join(" "), promise: promise.join(" "), summary: summary.join(" ") };
}

function textInPicture() {
  return inScope("svg text").map((element) => element.textContent).join(" ").replace(/\s+/g, " ");
}

function missingInPicture(sentences) {
  const shown = textInPicture();
  return sentences.filter((sentence) => !shown.includes(sentence));
}

function undrawnInPicture() {
  return inScope("svg text").flatMap(undrawnWords);
}

function pictureShown({ task, promise }) {
  const boxOf = (line) => inScope("svg text").find((element) => element.textContent.includes(line))?.getBoundingClientRect();
  const [asked, answered] = [boxOf(task[0]), boxOf(promise[0])];
  if (!asked || !answered) return "Auftrag oder Zusage fehlt";
  if (answered.top >= asked.bottom) return TALL;
  return answered.left >= asked.right ? WIDE : "weder hoch noch quer";
}

function marcusInTavern(sign) {
  const board = inScope("svg text").find((element) => element.textContent.trim() === sign)?.getBoundingClientRect();
  const marcus = inScope('img[src*="bueste-marcus"]')[0]?.getBoundingClientRect();
  if (!board || !marcus) return false;
  const middle = board.left + board.width / HALF;
  return marcus.left < middle && marcus.right > middle && marcus.top >= board.top && marcus.bottom > board.bottom;
}

function phonePlaces() {
  return [...document.querySelector(window.scopeUnderTest).querySelectorAll(".ab-klingel")].map((bell) => bell.getBoundingClientRect().top - bell.ownerSVGElement.getBoundingClientRect().top);
}

function figureOfHermes() {
  return inScope("svg .ab-hoerer")[0].parentElement.getBoundingClientRect();
}

function stopsOfNote(moments) {
  const NEAR_PX = 40;
  const places = {
    chat: inScope("svg .ab-s1")[0].parentElement.getBoundingClientRect(),
    Hermes: figureOfHermes(),
    Taverne: inScope("svg .ab-klingel")[0].getBoundingClientRect(),
  };
  const distanceTo = ({ left, top, right, bottom }, note) => Math.hypot(Math.max(left - note.left, 0, note.left - right), Math.max(top - note.top, 0, note.top - bottom));
  return moments.map((moment) => {
    stopStoryAt(moment);
    const [note] = shownNotes();
    if (!note) return "unsichtbar";
    const [nearest] = Object.entries(places).sort(([, one], [, other]) => distanceTo(one, note) - distanceTo(other, note));
    return distanceTo(nearest[1], note) <= NEAR_PX ? nearest[0] : "unterwegs";
  });
}

function taskReachesHermes() {
  const REACH_PX = 24;
  const [string] = inScope("svg .ab-c1");
  const [chat] = inScope("svg .ab-s1").map((task) => task.parentElement);
  const card = chat.getBoundingClientRect();
  const placeAt = (length) => string.getPointAtLength(length).matrixTransform(string.getScreenCTM());
  const [start, end] = [placeAt(0), placeAt(string.getTotalLength())];
  const isNear = ({ x: left, y: top }, box) => left > box.left - REACH_PX && left < box.right + REACH_PX && top > box.top - REACH_PX && top < box.bottom + REACH_PX;
  return isNear(start, card) && isNear(end, figureOfHermes());
}

function unusedWidthPercent() {
  const HUNDRED = 100;
  const figure = document.querySelector(`${SECTION} figure`).parentElement;
  const style = getComputedStyle(figure);
  const usable = figure.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const drawn = inScope("svg").find((drawing) => drawing.closest("[role=img]")).getBoundingClientRect().width;
  return Math.round(HUNDRED * (1 - drawn / usable));
}

function shownNotes() {
  return inScope("svg .ab-zettel").filter((note) => opacityOf(note) > 0).map((note) => {
    const { left, top, width, height } = note.getBoundingClientRect();
    return { left: left + width / HALF, top: top + height / HALF };
  });
}

function promiseShown(line) {
  return Math.max(...inScope("svg text").filter((text) => text.textContent.includes(line)).map((text) => opacityOf(text)));
}

function stopStoryAt(moment) {
  for (const animation of document.querySelector(`${SECTION} figure`).getAnimations({ subtree: true })) {
    animation.pause();
    animation.currentTime = moment;
  }
  window.notesBefore = shownNotes();
}

function promiseVanishes(line) {
  const BETWEEN_TWO_LOOKS_MS = 40;
  const LOOKS = 22;
  const running = document.querySelector(`${SECTION} figure`).getAnimations({ subtree: true });
  for (const animation of running) animation.pause();
  return [...Array(LOOKS).keys()].map((look) => {
    for (const animation of running) animation.currentTime = look * BETWEEN_TWO_LOOKS_MS;
    return promiseShown(line);
  });
}

function suddenlyThere(notesBefore = null) {
  const BETWEEN_TWO_LOOKS_MS = 40;
  const NEAR_PX = 30;
  const running = document.querySelector(`${SECTION} figure`).getAnimations({ subtree: true });
  const lastsMs = Math.max(...running.map((animation) => animation.effect.getComputedTiming().endTime));
  for (const animation of running) animation.pause();
  const found = [];
  let before = notesBefore;
  for (let moment = 0; moment <= lastsMs; moment += BETWEEN_TWO_LOOKS_MS) {
    for (const animation of running) animation.currentTime = moment;
    const notes = shownNotes();
    const isNew = (note) => before !== null && !before.some((old) => Math.hypot(old.left - note.left, old.top - note.top) < NEAR_PX);
    if (notes.length === 0) found.push(`${moment} ms: kein Zettel zu sehen`);
    if (notes.some(isNew)) found.push(`${moment} ms: ein Zettel erscheint aus dem Nichts`);
    if (!inScope("svg .ab-schnur").every((string) => opacityOf(string) === 1 && getComputedStyle(string).strokeDashoffset === "0px")) found.push(`${moment} ms: Die goldene Schnur fehlt`);
    before = notes;
  }
  for (const animation of running) animation.play();
  return found;
}

function watchStory(sentences) {
  const RINGING_MOVES_PX = 1;
  const atRest = phonePlaces();
  window.story = [];
  let hasRung = false;
  const look = () => {
    hasRung ||= phonePlaces().some((place, index) => Math.abs(place - atRest[index]) > RINGING_MOVES_PX);
    const shown = textInPicture();
    const now = { call: hasRung };
    for (const [what, sentence] of Object.entries(sentences)) now[what] = shown.includes(sentence);
    const last = window.story.at(-1);
    if (!last || Object.keys(now).some((what) => now[what] !== last[what])) window.story.push(now);
    requestAnimationFrame(look);
  };
  look();
}

function assistantInChat(headText) {
  const section = document.querySelector(SECTION);
  const heads = inScope("text, span").filter((element) => section.contains(element) && element.textContent.trim() === headText).map((element) => element.getBoundingClientRect());
  const isBesideHead = (logo) => heads.some((head) => {
    const middle = logo.top + logo.height / HALF;
    return logo.right <= head.left + ROUNDING_PX && head.left - logo.right < head.width && middle > head.top && middle < head.bottom;
  });
  const isSeen = (logo) => logo.naturalWidth > 0 && opacityOf(logo) >= FULLY_SHOWN && isBesideHead(logo.getBoundingClientRect());
  const logos = [...section.querySelectorAll('img[src*="logo-"]')].filter(isSeen);
  const files = Object.keys(ASSISTANT_OF_LOGO).filter((file) => logos.some((logo) => logo.src.includes(`logo-${file}`)));
  return files.map((file) => ASSISTANT_OF_LOGO[file]).join(" und ");
}

function watchAgreement(headText) {
  const nextFrame = window.__testuhr?.requestRealFrame ?? requestAnimationFrame;
  window.agreed = [];
  const look = () => {
    const calling = assistantInHeadline();
    if (calling && calling === assistantInChat(headText) && calling !== window.agreed.at(-1)) window.agreed.push(calling);
    nextFrame(look);
  };
  look();
}

const CONSTANTS = `const TALL = ${JSON.stringify(TALL)}; const WIDE = ${JSON.stringify(WIDE)}; const SECTION = ${JSON.stringify(SECTION)};`;
const FUNCTIONS = [
  CONSTANTS, ...CALLER_FUNCTIONS, ...TURNING_FUNCTIONS, everyLine, undrawnWords, wrongAboutWingInCorner, textInPicture, missingInPicture, undrawnInPicture, pictureShown, marcusInTavern, taskReachesHermes, unusedWidthPercent,
  phonePlaces, figureOfHermes, stopsOfNote, shownNotes, promiseShown, stopStoryAt, promiseVanishes, suddenlyThere, watchStory, assistantInChat, watchAgreement,
];

function condition(call, scope = SECTION) {
  return inPage(call, { scope, functions: FUNCTIONS });
}

function ask(tab, call, scope) {
  return tab.evaluate(condition(call, scope));
}

async function bringIntoView(tab) {
  await tab.evaluate(`document.querySelector('${SECTION}').scrollIntoView({ behavior: "instant", block: "start" })`);
}

async function loadPictureAndReturnToCaller(tab) {
  await bringIntoView(tab);
  await tab.settle();
  await tab.evaluate(`scrollTo({ top: 0, behavior: "instant" })`);
}

function everySentence(lang) {
  return [...Object.values(sentencesOf(lang)), ...WORDS[lang].captions];
}

async function waitForFinishedPicture(tab, lang = "en") {
  await tab.until("Auftrag, Zusage, Zusammenfassung und alle Bildunterschriften stehen da", condition(`missingInPicture(${JSON.stringify(everySentence(lang))}).length === 0`));
  await tab.settle();
}

async function assertPicture(tab, { lang = "en", shown, where }) {
  assert.equal(await ask(tab, `pictureShown(${JSON.stringify(WORDS[lang])})`), shown, `${where}: Das Bild steht falsch`);
}

async function assertPicturesInPlace(tab, { lang, where }) {
  await tab.until(`${where}: Caesar, Marcus und Hermes’ Flügel sind geladen`, condition(`["bueste-caesar", "bueste-marcus", "reel-fluegel"].every((file) => inScope('img[src*="' + file + '"]').some((picture) => picture.naturalWidth > 0))`));
  assert.deepEqual(await ask(tab, "wrongAboutWingInCorner()"), [], `${where}: Der Flügel sitzt nicht frei oben rechts`);
  assert.ok(await ask(tab, `marcusInTavern(${JSON.stringify(WORDS[lang].sign)})`), `${where}: Marcus steht nicht unter dem Schild der Taverne`);
}

function storyTests(onDesktop) {
  for (const [visitor, options] of Object.entries({ "Mit „weniger Bewegung“": { reducedMotion: true }, "Ohne JavaScript": { scripts: false } })) {
    test(`${visitor} ist das fertige Bild sofort da, im Chat steht Claudes Logo, und nichts klingelt oder bewegt sich`, () =>
      onDesktop(options, async (tab) => {
        await ask(tab, `watchStory(${JSON.stringify(sentencesOf("en"))})`);
        await bringIntoView(tab);
        await waitForFinishedPicture(tab);
        assert.deepEqual(await tab.evaluate("window.story"), [FINISHED], "Auftrag (task), Zusage (promise) und Zusammenfassung (summary) stehen nicht von Anfang an da, oder das Telefon klingelt (call)");
        await tab.until("Im Chat steht Claudes Logo", condition(`assistantInChat(${JSON.stringify(WORDS.en.chatHead)}) === "Claude"`));
        if (options.reducedMotion) assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
      }));
  }

  test("Handy im Querformat (844×390): Beim Durchscrollen wird das Bild fertig, auch wenn es nie ganz hineinpasst", () =>
    onDesktop({ ...PHONE_SIDEWAYS, ...FAST_ANIMATIONS }, async (tab) => {
      await scrollThrough(tab, "loslegen");
      await waitForFinishedPicture(tab);
    }));
}

function noteTests(onDesktop) {
  for (const size of [LAPTOP, HALF_WINDOW, PHONE]) {
    test(`${size.width}×${size.height}: Zettel und goldene Schnur sind vom ersten Augenblick an da, der Zettel reist, und nichts davon erscheint aus dem Nichts`, () =>
      onDesktop(size, async (tab) => {
        await bringIntoView(tab);
        await tab.until("Der Ablauf hat begonnen", STORY_RUNS);
        assert.deepEqual(await ask(tab, "suddenlyThere()"), []);
      }));

    test(`${size.width}×${size.height}: Der Zettel geht vom Chat zu Hermes, weiter zur Taverne, zurück zu Hermes und wieder hoch zum Chat`, () =>
      onDesktop(size, async (tab) => {
        await bringIntoView(tab);
        await tab.until("Der Ablauf hat begonnen", STORY_RUNS);
        const moments = NOTE_STOPS.map(([, moment]) => Number(moment));
        assert.deepEqual(await ask(tab, `stopsOfNote(${JSON.stringify(moments)})`), NOTE_STOPS.map(([place]) => place));
      }));

    test(`${size.width}×${size.height}: Wählt man mitten im Anruf einen anderen Auftrag, gleitet der Zettel aus Hermes’ Hand zum Chat zurück, und die Zusage blendet aus`, () =>
      onDesktop(size, async (tab) => {
        await bringIntoView(tab);
        await tab.until("Der Ablauf hat begonnen", STORY_RUNS);
        await ask(tab, `stopStoryAt(${TAVERN_HAS_PROMISED_MS})`);
        assert.ok(await tab.evaluate(clickByText(`${SECTION} button`, "Find the cloak")), "Es fehlt der Knopf „Find the cloak“");
        const promise = await ask(tab, `promiseVanishes(${JSON.stringify(WORDS.en.promise[0])})`);
        assert.ok(promise[0] >= FULLY_SHOWN, `Die Zusage ist nach dem Antippen sofort weg, sichtbar sind ${promise[0]}`);
        assert.ok(promise.at(-1) < BARELY_SHOWN, `Die Zusage ist am Ende noch zu ${promise.at(-1)} sichtbar`);
        assert.deepEqual(await ask(tab, "suddenlyThere(window.notesBefore)"), []);
      }));
  }
}

function turningTests(onDesktop) {
  test("Unter 1000 px Breite steht das Bild hoch, ab 1000 px quer, auch wenn man das Fenster nur zieht, und der Ablauf beginnt dabei nicht von vorn", () =>
    onDesktop(LAPTOP, async (tab) => {
      await bringIntoView(tab);
      await waitForFinishedPicture(tab);
      await assertPicture(tab, { shown: WIDE, where: "1280 px" });
      await ask(tab, "watchTurning()");
      for (const size of [WIDEST_WITH_TALL_PICTURE, NARROWEST_WITH_WIDE_PICTURE, TABLET, LAPTOP]) {
        await tab.resize(size);
        const where = `Auf ${size.width} px gezogen`;
        assert.deepEqual(await ask(tab, `missingInPicture(${JSON.stringify(everySentence("en"))})`), [], `${where}: Das Bild ist nicht mehr fertig`);
        await assertPicture(tab, { shown: pictureAt(size), where });
      }
      const { framesAfterwards, differences } = await tab.evaluate("window.turning");
      assert.ok(framesAfterwards > 0, "Nach dem Zurückziehen wurde kein Bild aufgezeichnet");
      assert.deepEqual(differences, [], "Nach dem Zurückziehen auf 1280 px steht nicht durchgehend das fertige Bild da");
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    }));

  test("Zieht man das Fenster mitten im Ablauf von 1280 auf 768 px, steht am Ende trotzdem das ganze fertige Bild da", async () => {
    let finished;
    await onDesktop({ ...TABLET, reducedMotion: true }, async (tab) => {
      finished = await ask(tab, "picture()");
    });
    await onDesktop(LAPTOP, async (tab) => {
      const { promise, summary } = sentencesOf("en");
      await bringIntoView(tab);
      await tab.until("Die Taverne sagt zu", condition(`missingInPicture(${JSON.stringify([promise])}).length === 0`));
      assert.deepEqual(await ask(tab, `missingInPicture(${JSON.stringify([summary])})`), [summary], "Der Ablauf ist vor dem Ziehen schon zu Ende");
      await tab.resize(TABLET);
      await bringIntoView(tab);
      await waitForFinishedPicture(tab);
      await assertPicture(tab, { shown: TALL, where: "Auf 768 px gezogen" });
      assert.deepEqual(await ask(tab, `differencesFrom(${JSON.stringify(finished)})`), [], "Nach dem Ziehen bleibt das Bild halb fertig stehen");
    });
  });
}

function callerTests(onDesktop) {
  test("Im Chatfenster steht immer das Logo des Assistenten, der oben gerade anruft, im queren wie im hohen Bild", { timeout: ZEITGRENZE_MS }, () =>
    onDesktop({ stoppedClock: true, ...FAST_ANIMATIONS }, async (tab) => {
      await loadPictureAndReturnToCaller(tab);
      await ask(tab, `watchAgreement(${JSON.stringify(WORDS.en.chatHead)})`, DESKTOP_VERSION);
      await untilFirstRing(tab);
      await letCallsPass(tab, CALLERS_IN_WIDE_PICTURE.length - 1);
      assert.deepEqual(await tab.evaluate("window.agreed"), CALLERS_IN_WIDE_PICTURE, "Im queren Bild zeigen Überschrift und Chatfenster nicht nacheinander gemeinsam alle Assistenten");
      await tab.resize(TABLET);
      await loadPictureAndReturnToCaller(tab);
      await letCallsPass(tab, CALLERS_IN_TALL_PICTURE.length);
      assert.deepEqual(await tab.evaluate("window.agreed"), [...CALLERS_IN_WIDE_PICTURE, ...CALLERS_IN_TALL_PICTURE], "Im hohen Bild wechselt das Logo nicht mit der Überschrift");
    }));
}

function lookTests({ onDesktop, onShared }) {
  onShared("Halb breites Browserfenster (740×990): Das Bild nutzt mindestens 90 % der Breite, und ein Strang führt vom Chat zu Hermes", { ...HALF_WINDOW, reducedMotion: true }, async (tab) => {
    const MOST_UNUSED_PERCENT = 10;
    await chooseLanguage(tab, "en");
    await bringIntoView(tab);
    await waitForFinishedPicture(tab);
    const unused = await ask(tab, "unusedWidthPercent()");
    assert.ok(unused <= MOST_UNUSED_PERCENT, `Neben dem Bild bleiben ${unused} % der Breite leer`);
    assert.ok(await ask(tab, "taskReachesHermes()"), "Kein Strang verbindet den Chat mit Hermes");
  });

  onShared("Im Abschnitt stehen genau die drei Schritte „Du sagst, was ansteht.“, „Hermes ruft an.“ und „Die Taverne sagt zu.“, dazu die drei Aufträge zum Aussuchen, kein Werkzeugname und keine MCP-Adresse, in beiden Sprachen", { ...LAPTOP, reducedMotion: true }, async (tab) => {
    for (const lang of ["en", "de"]) {
      await chooseLanguage(tab, lang);
      await assertOnlyTheThreeSteps(tab, ask, { lang });
    }
  });

  for (const size of [LAPTOP, TABLET]) {
    onShared(`${size.width}×${size.height}: Nach „DE“ und wieder „EN“ stehen alle Sätze des Bildes in der gewählten Sprache da, auch „Hermes ruft an.“, und jedes Wort ist gezeichnet`, { ...size, reducedMotion: true }, async (tab) => {
      for (const lang of ["de", "en"]) {
        await chooseLanguage(tab, lang);
        assert.deepEqual(await ask(tab, `missingInPicture(${JSON.stringify(everySentence(lang))})`), [], `Nach „${lang.toUpperCase()}“ fehlen Sätze im Bild`);
        assert.deepEqual(await ask(tab, "undrawnInPicture()"), [], `Nach „${lang.toUpperCase()}“ stehen Wörter im Bild, sind aber nicht gezeichnet`);
      }
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  }

  for (const size of SIZES) {
    onShared(`${size.width}×${size.height}: Überschrift und jeder Text im Bild sind auf Englisch und Deutsch vollständig lesbar, Marcus, Hermes und sein Flügel stehen richtig`, { ...size, reducedMotion: true }, async (tab) => {
      for (const lang of ["en", "de"]) {
        const where = `${size.width}×${size.height}, ${lang}`;
        await chooseLanguage(tab, lang);
        await bringIntoView(tab);
        await waitForFinishedPicture(tab, lang);
        await assertPicture(tab, { lang, shown: pictureAt(size), where });
        await assertPicturesInPlace(tab, { lang, where });
        const seen = await ask(tab, "whatIsShown()");
        assertReadable(seen, where);
        assertOnlyLanguage(seen, lang, SAME_IN_BOTH_LANGUAGES);
        assertNothingForbidden(seen, lang);
      }
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    });
  }

  test("Ein Vorleseprogramm liest vor dem Schutz die Überschrift, die Auswahl und genau eine Bildbeschreibung in Leserichtung des Bildes, die Zeilen im Bild nicht noch einmal", () =>
    onDesktop({ reducedMotion: true, ...FAST_ANIMATIONS }, async (tab) => {
      for (const size of [LAPTOP, TABLET]) {
        await tab.resize(size);
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          await assertReadOnce(tab, { lang, shown: pictureAt(size), where: `${size.width} px, ${lang}` });
        }
      }
    }));
}

function assertNoScriptErrors(tab) {
  assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
}

async function assertReadOnce(tab, { lang, shown, where }) {
  const { heading, choice, described, next } = WORDS[lang];
  const order = [heading, next];
  const page = await tab.readAloud("document.body");
  const headings = page.filter(({ role, name }) => role === "heading" && order.includes(name)).map(({ name }) => name);
  assert.deepEqual(headings, order, `${where}: Die Überschrift wird nicht genau einmal vor dem Schutz vorgelesen`);
  const section = await tab.readAloud(`document.querySelector(${JSON.stringify(SECTION)})`);
  const pictures = section.filter(({ role, name }) => /^(image|img|graphics)/i.test(role) || (role === "figure" && name)).map(({ name }) => name);
  assert.equal(pictures.length, 1, `${where}: Vorgelesen wird nicht genau ein Bild: ${pictures.join(" | ")}`);
  assert.deepEqual([READING_DIRECTION[lang][shown], ...described].filter((words) => !pictures[0].includes(words)), [], `${where}: Das sagt die Bildbeschreibung nicht: ${pictures[0]}`);
  const besides = section.filter(({ role, name }) => role === "StaticText" && ![heading, choice.asked, ...choice.tasks].some((words) => words.includes(name.trim()))).map(({ name }) => name);
  assert.deepEqual(besides, [], `${where}: Außer Überschrift, Auswahl und Bildbeschreibung wird noch etwas vorgelesen`);
}

describe("Startseite: Wie dein Assistent zum Hörer greift", { skip: SKIP }, () => {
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

  async function openHome({ scripts = true, stoppedClock = false, ...options }) {
    const tab = await browser.openTab({ ...LAPTOP, ...options });
    if (stoppedClock) await tab.uhr.anhalten();
    assert.equal(await tab.open(HOME, { scripts }), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
    if (scripts) {
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
      await tab.settle();
    }
    assert.ok(await tab.evaluate(`Boolean(document.querySelector('${SECTION}')?.checkVisibility())`), `Die Startseite ${HOME} hat keinen sichtbaren Abschnitt „${WORDS.en.heading}“ (Sprungziel loslegen)`);
    return tab;
  }

  async function onDesktop(options, check) {
    const tab = await openHome(options);
    try {
      await check(tab);
      assertNoScriptErrors(tab);
    } finally {
      await tab.close();
    }
  }

  storyTests(onDesktop);
  noteTests(onDesktop);
  turningTests(onDesktop);
  callerTests(onDesktop);
  const { onShared, describePages } = sharedPages((options) => openHome({ ...options, ...FAST_ANIMATIONS }));
  lookTests({ onDesktop, onShared });
  describePages({ "Kein Skript bricht ab": assertNoScriptErrors });
});
