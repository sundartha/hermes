import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { goToScene, holdStoryWhen, rewindStory, STORY_CLOCK, TAVERN, untilStoryHolds, untilTitleIsReadable } from "./anrufkarte-im-browser.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { inPage } from "./startseite-im-browser.js";

const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const TITLE = 0;
const BEDROOM = 1;
const SENATE = 3;
const BANQUET = 4;
const LAST_SENTENCE = 5;
const BROWSER_LANGUAGE = Object.freeze({ en: "en-US", de: "de-DE" });
const FIRST_SENTENCE = Object.freeze({ bedroom: "Good morning, Caesar.", tavern: "Hello, this is Hermes." });
const TAVERN_TALK = Object.freeze({
  en: { hermes: "Can you cook for 40 guests tonight?", cook: "40 guests? Tonight?" },
  de: { hermes: "Kochen Sie heute Abend für 40 Gäste?", cook: "40 Gäste? Heute Abend?" },
});
const SPEECH_WHILE_PHONE_RINGS = "Gaul is … uh …";
const HERMES_ANSWERS = "Caesar is speaking in the Senate right now.";
const LAST_REPLY = "Ever since it got Hermes.";

const bubbleWith = (sentence) => `[...document.querySelectorAll("[data-geschichte] [data-blase]")].some((bubble) => (${isShown})(bubble) && bubble.innerText.replace(/\\s+/gu, " ").includes("${sentence}"))`;

const onlyBubbleWith = (sentence) => `((bubbles) => bubbles.length === 1 && getComputedStyle(bubbles[0]).opacity === "1")([...document.querySelectorAll("[data-geschichte] [data-blase]")].filter(${isShown})) && ${bubbleWith(sentence)}`;

const CLOSING_IS_READABLE = `((closing) => (${isShown})(closing) && getComputedStyle(closing).opacity === "1")(document.querySelector("[data-geschichte] .fa-schluss"))`;

const COOKS_PHONE_RINGS = `document.querySelector('[data-geschichte] [data-teil="telefon-koch"]').matches('[data-stand~="klingelt"]')`;

function widthOutsideNote() {
  const note = document.querySelector("[data-geschichte] .zt").getBoundingClientRect();
  const heading = document.createRange();
  heading.selectNodeContents(document.querySelector("[data-geschichte] .zt-kopf"));
  const { right } = heading.getBoundingClientRect();
  return Math.max(0, Math.round(right - note.right), Math.round(note.right - innerWidth));
}

function watchPhone(name, neighbour) {
  const boxOf = (part) => document.querySelector(`[data-geschichte] [data-teil="${part}"]`);
  const [phone, card] = [boxOf(name), boxOf(neighbour)];
  window.cutPhone = new Set();
  const look = () => {
    const [front, back] = [card.getBoundingClientRect(), phone.getBoundingClientRect()];
    const isInWindow = back.left < innerWidth && back.right > 0;
    const overlap = Math.min(front.right, back.right) - Math.max(front.left, back.left);
    if (isInWindow && isShown(card) && overlap > 1 && front.bottom > back.top) window.cutPhone.add(`${Math.round(overlap)} px`);
    requestAnimationFrame(look);
  };
  look();
}

function hiddenPartOfPhone(name) {
  const { left, right } = document.querySelector(`[data-geschichte] [data-teil="${name}"]`).getBoundingClientRect();
  return right <= 0 ? 0 : Math.max(0, Math.round(-left));
}

function placeOfPhone() {
  const { left, right } = document.querySelector('[data-geschichte] [data-teil="telefon-koch"]').getBoundingClientRect();
  return { "left": Math.round(left), "inPicture": left >= 0 && right <= innerWidth };
}

async function loadFigures() {
  const pictures = [...document.querySelectorAll("[data-geschichte] .f-fig img")];
  for (const picture of pictures) picture.loading = "eager";
  await Promise.all(pictures.map((picture) => picture.decode()));
}

function outlineOfPicture(picture) {
  const VISIBLE_FROM = 40;
  const RGBA = 4;
  const canvas = Object.assign(document.createElement("canvas"), { width: picture.naturalWidth, height: picture.naturalHeight });
  const pen = canvas.getContext("2d");
  pen.drawImage(picture, 0, 0);
  const { data, width } = pen.getImageData(0, 0, canvas.width, canvas.height);
  const columns = [...data].flatMap((value, place) => (place % RGBA === RGBA - 1 && value > VISIBLE_FROM ? [Math.floor(place / RGBA) % width] : []));
  const edges = columns.reduce(([from, to], column) => [Math.min(from, column), Math.max(to, column)], [width, 0]);
  const share = edges.map((column) => column / width);
  const isMirrored = new DOMMatrix(getComputedStyle(picture).transform).a < 0 || new DOMMatrix(getComputedStyle(picture.parentElement).transform).a < 0;
  const [from, to] = isMirrored ? share.map((part) => 1 - part).reverse() : share;
  const { left, width: shown } = picture.getBoundingClientRect();
  return [left + from * shown, left + to * shown];
}

function cutFigures() {
  const figures = [...document.querySelectorAll("[data-geschichte] .f-fig img")].filter(isShown);
  const outlines = figures.map((guest) => {
    const [left, right] = outlineOfPicture(guest);
    return { picture: guest.getAttribute("src"), left: Math.round(left), right: Math.round(right) };
  });
  const isCutAt = (edge) => ({ left, right }) => left < edge && right > edge;
  return outlines.filter((outline) => isCutAt(0)(outline) || isCutAt(innerWidth)(outline));
}

function topOfHead(picture) {
  const VISIBLE_FROM = 40;
  const RGBA = 4;
  const canvas = Object.assign(document.createElement("canvas"), { width: picture.naturalWidth, height: picture.naturalHeight });
  const pen = canvas.getContext("2d");
  pen.drawImage(picture, 0, 0);
  const { data } = pen.getImageData(0, 0, canvas.width, canvas.height);
  const firstVisible = data.findIndex((value, place) => place % RGBA === RGBA - 1 && value > VISIBLE_FROM);
  const { top, height } = picture.getBoundingClientRect();
  return top + (Math.floor(firstVisible / RGBA / canvas.width) / canvas.height) * height;
}

function headsUnderBubbles() {
  const shown = (selector) => [...document.querySelectorAll(`[data-geschichte] ${selector}`)].filter(isShown);
  const bubbles = shown("[data-blase]").map((bubble) => bubble.getBoundingClientRect());
  const isCovered = (picture) => {
    const { left, right } = picture.getBoundingClientRect();
    return bubbles.some((bubble) => bubble.left < right && bubble.right > left && bubble.bottom > topOfHead(picture));
  };
  return shown(".f-sen img").filter(isCovered).map((picture) => picture.getAttribute("src"));
}

function overlapOfBubbles() {
  const [first, second] = [...document.querySelectorAll("[data-geschichte] [data-blase]")].filter(isShown).map((bubble) => bubble.getBoundingClientRect());
  return Math.max(0, Math.round(first.bottom - second.top));
}

function cutFurniture() {
  const furniture = [...document.querySelectorAll("[data-geschichte] [data-moebel]")];
  return Object.fromEntries(furniture.map((piece) => {
    const { left, right } = piece.getBoundingClientRect();
    return [piece.dataset.moebel, left < innerWidth && right > innerWidth ? "angeschnitten" : "ganz oder gar nicht"];
  }));
}

function besideTheMiddle() {
  const HARDLY_VISIBLE = 0.04;
  const story = document.querySelector("[data-geschichte]");
  const parts = { "Überschrift": story.querySelector('[data-teil="titel"] h2'), "Hahn": story.querySelector('[data-titelbild="Hahn"]'), "Geschichte abspielen": story.querySelector(".fa-spiel"), "Mit Ton": story.querySelector(".fa-ton") };
  const { clientWidth } = document.documentElement;
  return Object.entries(parts).flatMap(([name, part]) => {
    const { left, right } = part.getBoundingClientRect();
    const [spaceLeft, spaceRight] = [left, clientWidth - right];
    const distance = Math.round(spaceLeft - spaceRight);
    return Math.abs(distance) > clientWidth * HARDLY_VISIBLE ? [`${name}: links ${distance} px mehr Platz als rechts`] : [];
  });
}

function gapBesideTable() {
  const parts = [...document.querySelectorAll('[data-geschichte] [data-teil="ort-garten"] rect')].map((part) => part.getBoundingClientRect());
  const table = parts.reduce((widest, part) => (part.width > widest.width && part.bottom >= innerHeight ? part : widest), new DOMRect());
  return { links: Math.max(0, Math.round(table.left)), rechts: Math.max(0, Math.round(innerWidth - table.right)) };
}

function wordsInLastLineOfHeading() {
  const HALF_A_LINE = 0.5;
  const text = document.createTreeWalker(document.querySelector("[data-geschichte] .zt-kopf"), NodeFilter.SHOW_TEXT);
  const words = [];
  while (text.nextNode()) {
    for (const { index, 0: word } of text.currentNode.data.matchAll(/\S+/gu)) {
      const range = document.createRange();
      range.setStart(text.currentNode, index);
      range.setEnd(text.currentNode, index + word.length);
      words.push(range.getBoundingClientRect());
    }
  }
  const last = words.at(-1);
  const isInLastLine = ({ bottom }) => bottom > last.top + last.height * HALF_A_LINE;
  return words.filter(isInLastLine).length;
}

function overlapsAtTheTop() {
  const parts = { Uhr: ".fa-uhr", Satz: ".fa-satz", Zettel: ".zt", Sprechblase: "[data-blase]" };
  const boxes = Object.entries(parts).flatMap(([name, selector]) => {
    const shown = [...document.querySelectorAll(`[data-geschichte] ${selector}`)].filter(isShown);
    return shown.map((element) => ({ name, box: element.getBoundingClientRect() }));
  });
  const isOn = (one, other) => Math.min(one.right, other.right) - Math.max(one.left, other.left) > 1 && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 1;
  return boxes.flatMap(({ name, box }, place) => boxes.slice(place + 1).filter((other) => isOn(box, other.box)).map((other) => `${name} auf ${other.name}`));
}

function phoneBesideBed() {
  const { left, right } = document.querySelector('[data-geschichte] [data-teil="tagesplan"]').getBoundingClientRect();
  return left >= 0 && right <= innerWidth ? "ganz zu sehen" : `von ${Math.round(left)} bis ${Math.round(right)} px`;
}

function speakersInSenate() {
  const boxOf = (part) => document.querySelector(`[data-geschichte] [data-teil="ort-senat"] [data-teil="${part}"]`).getBoundingClientRect();
  const TRANSPARENT_SIDE_OF_BUST = 0.12;
  const isWhole = ({ left, right, width }, transparent) => left + transparent * width >= 0 && right - transparent * width <= innerWidth;
  return { caesar: isWhole(boxOf("figur-caesar"), TRANSPARENT_SIDE_OF_BUST), phone: isWhole(boxOf("telefon-kleopatra"), 0) };
}

function skyAboveRoof(room) {
  const { top } = document.querySelector(`[data-geschichte] [data-teil="${room}"] .f-dach rect`).getBoundingClientRect();
  return Math.max(0, Math.round(top));
}

function testRoomsFillPicture(onStory) {
  for (const size of [{ width: 390, height: 664 }, { width: 390, height: 844 }, { width: 740, height: 990 }]) {
    for (const [scene, room, name, arrived] of [
      [BEDROOM, "ort-zimmer", "das Schlafzimmer", bubbleWith(FIRST_SENTENCE.bedroom)],
      [TAVERN, "ort-taverne", "die Taverne", bubbleWith(FIRST_SENTENCE.tavern)],
      [SENATE, "ort-senat", "der Senat", bubbleWith(HERMES_ANSWERS)],
    ]) {
      onStory(`${size.width}×${size.height}: Wie am Computer füllt ${name} das Bild bis zum oberen Rand`, size, async (tab) => {
        await holdStoryWhen(tab, arrived);
        await goToScene(tab, scene);
        await untilStoryHolds(tab, "Das Gespräch läuft");
        assert.equal(await tab.evaluate(inPage(`skyAboveRoof("${room}")`, { functions: [skyAboveRoof] })), 0, "So viele Pixel Himmel sind über dem Dach");
      });
    }
  }
}

function testHalfWindow(onStory) {
  for (const size of [{ width: 560, height: 800 }, { width: 740, height: 990 }, { width: 820, height: 1180 }]) {
    for (const lang of ["en", "de"]) {
      onStory(`${size.width}×${size.height}: Uhr, Satz, Zettel und Sprechblasen liegen in der Taverne nebeneinander, nichts verdeckt etwas anderes (${lang})`, { ...size, browserLanguage: BROWSER_LANGUAGE[lang] }, async (tab) => {
        await holdStoryWhen(tab, onlyBubbleWith(TAVERN_TALK[lang].hermes));
        await goToScene(tab, TAVERN);
        const overlaps = () => tab.evaluate(inPage("overlapsAtTheTop()", { functions: [isShown, overlapsAtTheTop] }));
        await untilStoryHolds(tab, "Hermes fragt den Koch");
        const whileHermesAsks = await overlaps();
        await holdStoryWhen(tab, onlyBubbleWith(TAVERN_TALK[lang].cook));
        await untilStoryHolds(tab, "Der Koch antwortet Hermes");
        assert.deepEqual({ whileHermesAsks, whileCookAnswers: await overlaps() }, { whileHermesAsks: [], whileCookAnswers: [] });
      });
    }

  }

  for (const size of [{ width: 390, height: 664 }, { width: 390, height: 750 }, { width: 740, height: 990 }, { width: 820, height: 1180 }]) {
    onStory(`${size.width}×${size.height}: Im Schlafzimmer ist das Telefon neben Caesar ganz zu sehen`, size, async (tab) => {
      await holdStoryWhen(tab, bubbleWith(FIRST_SENTENCE.bedroom));
      await goToScene(tab, BEDROOM);
      await untilStoryHolds(tab, "Der Assistent sagt den ersten Satz");
      assert.equal(await tab.evaluate(inPage("phoneBesideBed()", { functions: [phoneBesideBed] })), "ganz zu sehen");
    });
  }
}

const NOTE_RESTS = `((note) => {
  const { top } = note.getBoundingClientRect();
  const rests = (${isShown})(note) && top === window.lastTopOfNote;
  window.lastTopOfNote = top;
  return rests;
})(document.querySelector("[data-geschichte] .zt"))`;

const PICTURE_ON_WALL_IS_SHOWN = `(${isShown})(document.querySelector("[data-geschichte] .f-wandbild"))`;

function testNoteOnWall(onStory) {
  for (const size of [{ width: 375, height: 667 }, { width: 402, height: 714 }, { width: 440, height: 794 }]) {
    onStory(`${size.width}×${size.height}: Das Wandbild im Schlafzimmer hängt da, bis der Zettel „Gastmahl“ an seine Stelle fällt, dann ragt nichts davon hervor`, size, async (tab) => {
      await holdStoryWhen(tab, bubbleWith(FIRST_SENTENCE.bedroom));
      await goToScene(tab, BEDROOM);
      await untilStoryHolds(tab, "Der Assistent sagt den ersten Satz");
      const before = await tab.evaluate(PICTURE_ON_WALL_IS_SHOWN);
      await holdStoryWhen(tab, NOTE_RESTS);
      await untilStoryHolds(tab, "Der Zettel hängt an der Wand");
      const after = await tab.evaluate(PICTURE_ON_WALL_IS_SHOWN);
      assert.deepEqual({ before, after }, { before: true, after: false }, "Das Wandbild ist zu sehen");
    });
  }
}

function testCleopatrasCall(onStory) {
  for (const size of [{ width: 390, height: 844 }, { width: 390, height: 664 }, { width: 900, height: 1043 }]) {
    onStory(`${size.width}×${size.height}: Während Hermes mit Kleopatra spricht, bleiben Caesar und sein Telefon ganz im Bild`, size, async (tab) => {
      await holdStoryWhen(tab, bubbleWith(HERMES_ANSWERS));
      await goToScene(tab, SENATE);
      await untilStoryHolds(tab, "Hermes antwortet Kleopatra");
      assert.deepEqual(await tab.evaluate(inPage("speakersInSenate()", { functions: [speakersInSenate] })), { caesar: true, phone: true });
    });
  }

  onStory("1366×600: Bei Kleopatras Anruf verdeckt die Antwort von Hermes ihren Satz nicht", { width: 1366, height: 600 }, async (tab) => {
    await holdStoryWhen(tab, bubbleWith(HERMES_ANSWERS));
    await goToScene(tab, SENATE);
    await untilStoryHolds(tab, "Hermes antwortet Kleopatra");
    assert.equal(await tab.evaluate(inPage("overlapOfBubbles()", { functions: [isShown, overlapOfBubbles] })), 0, "So viele Pixel sind verdeckt");
  });

  onStory("740×360: Bei Kleopatras Anruf ist nur die Antwort von Hermes zu sehen, sobald er spricht", { width: 740, height: 360 }, async (tab) => {
    await holdStoryWhen(tab, bubbleWith(HERMES_ANSWERS));
    await goToScene(tab, SENATE);
    await untilStoryHolds(tab, "Hermes antwortet Kleopatra");
    const shown = await tab.evaluate(`[...document.querySelectorAll("[data-geschichte] [data-blase]")].filter(${isShown}).map((bubble) => bubble.dataset.blase)`);
    assert.deepEqual(shown, ["c5"], "Zu sehen sind diese Sprechblasen");
  });

  for (const size of [{ width: 844, height: 390 }, { width: 1440, height: 789 }, { width: 1024, height: 768 }]) {
    onStory(`${size.width}×${size.height}: Bei Kleopatras Anruf liegt keine Sprechblase auf den Köpfen der Senatoren`, size, async (tab) => {
      await holdStoryWhen(tab, bubbleWith(HERMES_ANSWERS));
      await goToScene(tab, SENATE);
      await untilStoryHolds(tab, "Hermes antwortet Kleopatra");
      await tab.evaluate(inPage("loadFigures()", { functions: [loadFigures] }));
      assert.deepEqual(await tab.evaluate(inPage("headsUnderBubbles()", { functions: [isShown, topOfHead, headsUnderBubbles] })), [], "Verdeckt sind");
    });
  }
}

function testCookIsCalled(openStory) {
  for (const size of [{ width: 360, height: 640 }, { width: 390, height: 664 }, { width: 500, height: 860 }, { width: 740, height: 990 }]) {
    test(`${size.width}×${size.height}: Die Karte des Anrufs liegt bis zum ersten Satz nie auf dem Telefon des Kochs`, async (context) => {
      const tab = await openStory(context, size);
      await tab.evaluate(inPage(`watchPhone("telefon-koch", "anrufkarte")`, { functions: [isShown, watchPhone] }));
      await holdStoryWhen(tab, bubbleWith(FIRST_SENTENCE.tavern));
      await goToScene(tab, TAVERN);
      await untilStoryHolds(tab, "Hermes sagt den ersten Satz");
      assert.deepEqual(await tab.evaluate("[...window.cutPhone]"), [], "So weit lag die Karte auf dem Telefon");
    });
  }

  for (const size of [{ width: 390, height: 664 }, { width: 740, height: 990 }]) {
    test(`${size.width}×${size.height}: Das Telefon des Kochs klingelt im Bild, und das Bild steht bis zum Gespräch still`, async (context) => {
      const tab = await openStory(context, size);
      await holdStoryWhen(tab, COOKS_PHONE_RINGS);
      await goToScene(tab, TAVERN);
      await untilStoryHolds(tab, "Das Telefon des Kochs klingelt");
      const ringing = await tab.evaluate(inPage("placeOfPhone()", { functions: [placeOfPhone] }));
      await holdStoryWhen(tab, bubbleWith(FIRST_SENTENCE.tavern));
      await untilStoryHolds(tab, "Hermes sagt den ersten Satz");
      const talking = await tab.evaluate(inPage("placeOfPhone()", { functions: [placeOfPhone] }));
      assert.deepEqual({ ringing, talking }, { "ringing": { ...talking, "inPicture": true }, talking });
    });
  }
}

describe("Startseite: In der Geschichte ist nichts angeschnitten", { skip: SKIP }, () => {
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

  async function openHome(options) {
    const tab = await browser.openTab({ beforeScripts: [STORY_CLOCK], ...options });
    assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
    return tab;
  }

  async function openStory(context, options) {
    const tab = await openHome(options);
    context.after(() => tab.close());
    return tab;
  }

  const { onShared, describePages } = sharedPages(openHome);

  function onStory(name, options, check) {
    onShared(name, { browserLanguage: BROWSER_LANGUAGE.en, ...options }, async (tab) => {
      await rewindStory(tab);
      await check(tab);
    });
  }

  for (const size of [{ width: 320, height: 454 }, { width: 375, height: 553 }]) {
    for (const lang of ["en", "de"]) {
      onStory(`${size.width}×${size.height}: Die Überschrift des Zettels mit den Aufgaben steht ganz auf dem Zettel (${lang})`, { ...size, browserLanguage: BROWSER_LANGUAGE[lang] }, async (tab) => {
        await goToScene(tab, TAVERN);
        await tab.until("Der Zettel hängt da", `(${isShown})(document.querySelector("[data-geschichte] .zt"))`);
        assert.equal(await tab.evaluate(inPage("widthOutsideNote()", { functions: [widthOutsideNote] })), 0, "So viele Pixel ragen über den Rand");
      });
    }
  }

  testCookIsCalled(openStory);

  for (const size of [{ width: 740, height: 990 }, { width: 820, height: 1106 }]) {
    onStory(`${size.width}×${size.height}: Im Schlafzimmer ist Caesars Telefon beim ersten Satz nicht angeschnitten`, size, async (tab) => {
      await holdStoryWhen(tab, bubbleWith(FIRST_SENTENCE.bedroom));
      await goToScene(tab, BEDROOM);
      await untilStoryHolds(tab, "Der Assistent sagt den ersten Satz");
      assert.equal(await tab.evaluate(inPage(`hiddenPartOfPhone("tagesplan")`, { functions: [hiddenPartOfPhone] })), 0, "So viele Pixel fehlen links");
    });
  }

  for (const size of [{ width: 390, height: 844 }, { width: 740, height: 1000 }, { width: 1024, height: 768 }]) {
    for (const [scene, situation, arrived] of [
      [SENATE, "Wenn Caesars Telefon während der Rede klingelt", bubbleWith(SPEECH_WHILE_PHONE_RINGS)],
      [SENATE, "Bei Kleopatras Anruf", bubbleWith(HERMES_ANSWERS)],
      [BANQUET, "Beim letzten Satz des Gastmahls", bubbleWith(LAST_REPLY)],
      [LAST_SENTENCE, "Beim Schlusssatz", CLOSING_IS_READABLE],
    ]) {
      onStory(`${size.width}×${size.height}: ${situation} ist niemand angeschnitten`, size, async (tab) => {
        await holdStoryWhen(tab, arrived);
        await goToScene(tab, scene);
        await untilStoryHolds(tab, situation);
        await tab.evaluate(inPage("loadFigures()", { functions: [loadFigures] }));
        assert.deepEqual(await tab.evaluate(inPage("cutFigures()", { functions: [isShown, outlineOfPicture, cutFigures] })), [], "Angeschnitten sind");
      });
    }
  }

  testNoteOnWall(onStory);
  testCleopatrasCall(onStory);
  testHalfWindow(onStory);
  testRoomsFillPicture(onStory);

  for (const size of [{ width: 1366, height: 600 }, { width: 2560, height: 1080 }, { width: 960, height: 970 }]) {
    onStory(`${size.width}×${size.height}: Auf dem Titelbild ragen das Regal und die Säule aus dem Schlafzimmer nicht angeschnitten ins Bild`, size, async (tab) => {
      await goToScene(tab, TITLE);
      await untilTitleIsReadable(tab);
      assert.deepEqual(await tab.evaluate(inPage("cutFurniture()", { functions: [cutFurniture] })), { regal: "ganz oder gar nicht", saeule: "ganz oder gar nicht" });
    });
  }

  for (const size of [{ width: 390, height: 844 }, { width: 740, height: 990 }, { width: 900, height: 1043 }, { width: 1000, height: 1000 }]) {
    onStory(`${size.width}×${size.height}: Auf dem Titelbild stehen Schrift, Hahn und beide Tasten in der Mitte`, size, async (tab) => {
      await goToScene(tab, TITLE);
      await untilTitleIsReadable(tab);
      assert.deepEqual(await tab.evaluate(inPage("besideTheMiddle()", { functions: [besideTheMiddle] })), [], "Neben der Mitte stehen");
    });
  }

  for (const size of [{ width: 844, height: 390 }, { width: 1366, height: 600 }, { width: 2560, height: 1080 }]) {
    onStory(`${size.width}×${size.height}: Der Tisch des Gastmahls reicht über die ganze Breite`, size, async (tab) => {
      await goToScene(tab, LAST_SENTENCE);
      await tab.until("Der Schlusssatz steht da", CLOSING_IS_READABLE);
      assert.deepEqual(await tab.evaluate(inPage("gapBesideTable()", { functions: [gapBesideTable] })), { links: 0, rechts: 0 }, "So viele Pixel fehlen neben dem Tisch");
    });
  }

  onStory("1280×620: Bricht die Überschrift des Zettels um, steht in der zweiten Zeile kein einzelnes Wort", { width: 1280, height: 620, browserLanguage: BROWSER_LANGUAGE.en }, async (tab) => {
    await goToScene(tab, TAVERN);
    await tab.until("Der Zettel hängt da", `(${isShown})(document.querySelector("[data-geschichte] .zt"))`);
    assert.equal(await tab.evaluate(inPage("wordsInLastLineOfHeading()", { functions: [wordsInLastLineOfHeading] })), "IS ON IT".split(" ").length, "Wörter in der letzten Zeile");
  });

  describePages();
});
