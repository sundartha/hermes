import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sharedPages } from "./gemeinsame-seite.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, FAST_ANIMATIONS, findChrome, isShown, NO_ANSWER, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { beginNextCall, CALLER_FUNCTIONS, FULLY_SHOWN, letCallsPass, opacityOf, PHONE_LABEL, untilFirstRing, untilNextCall } from "./startbildschirm-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { inPage, inScope, isClipped } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const LARGE_SCREEN = Object.freeze({ width: 1920, height: 1080 });
const LOW_WINDOW = Object.freeze({ width: 1440, height: 500 });
const WIDE_WINDOW = Object.freeze({ width: 1920, height: 800 });
const HALF_WINDOW = Object.freeze({ width: 900, height: 1043 });
const LOW_LAPTOP = Object.freeze({ width: 1366, height: 650 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const TINY_PHONE = Object.freeze({ width: 320, height: 454 });
const TABLET = Object.freeze({ width: 768, height: 1024 });
const TABLET_SIDEWAYS = Object.freeze({ width: 1024, height: 768 });
const NARROWEST_SIDE_BY_SIDE = Object.freeze({ width: 1001, height: 800 });
const STACKED_SIZES = [{ width: 320, height: 568 }, { width: 375, height: 553 }, { width: 390, height: 664 }, PHONE, { width: 430, height: 932 }, TABLET, HALF_WINDOW];
const WIDER_THAN_TALL_SIZES = [{ width: 1093, height: 945 }, { width: 1250, height: 1000 }];

const TOLERANCE_PX = 1;
const PROBE_STEPS = 6;
const SEVERAL_CALLS = 3;
const LATEST_MS = 2000;
const SLOW_COMPUTER_MS = 500;
const IMAGES = /\.(png|webp|svg|avif|jpg)$/;
const FONTS = /\.woff2$/;
const IMAGES_AND_FONTS = /\.(png|webp|svg|avif|jpg|woff2)$/;
const SCRIPTS = /\.m?js$/;

const HEADLINE = Object.freeze({
  en: (assistant) => `Your ${assistant} makes your calls.`,
  de: (assistant) => `Dein ${assistant} ruft für dich an.`,
});
const WORDS = Object.freeze({
  en: {
    lede: "Hermes gives your AI assistant a phone number of its own. It makes appointments, books tables and picks up when you can’t.",
    button: "Connect your assistant",
    phone: PHONE_LABEL.en,
    bust: "Bust of Julius Caesar. Tap him and he answers.",
    sign: "GAIUS JULIUS CAESAR Hasn’t answered his own phone since 2026.",
    voices: ["“My assistant books the table. I make the entrance.”", "“I set out to conquer the world. Not customer service.”", "“I came, I saw, I had someone call.”"],
  },
  de: {
    lede: "Hermes gibt deinem KI-Assistenten eine eigene Telefonnummer. Er macht Termine, reserviert Tische und geht ran, wenn du nicht kannst.",
    button: "Assistenten verbinden",
    phone: PHONE_LABEL.de,
    bust: "Büste von Julius Caesar. Tipp ihn an, dann antwortet er.",
    sign: "GAIUS JULIUS CAESAR Geht seit 2026 nicht mehr selbst ans Telefon.",
    voices: ["„Mein Assistent reserviert. Ich erscheine.“", "„Ich wollte die Welt erobern. Nicht den Kundendienst.“", "„Ich kam, sah und ließ anrufen.“"],
  },
});

function saying(wording) {
  const letters = (text) => text.replace(/\s+/g, "");
  return inScope(":not(svg, svg *)").findLast((element) => letters(shownText(element)) === letters(wording));
}

function described(selector, attribute, wording) {
  return inScope(selector).find((element) => element.getAttribute(attribute) === wording);
}

function partsOf(words) {
  return {
    Kopf: document.querySelector("header"),
    Überschrift: inScope("h1")[0],
    Satz: saying(words.lede),
    Knopf: inScope("#top button").find((element) => shownText(element) === words.button),
    Telefon: described("[aria-label]", "aria-label", words.phone),
    Büste: described("button", "aria-label", words.bust),
    Schild: saying(words.sign),
    ...Object.fromEntries(words.voices.map((voice, index) => [`Stimme ${index + 1}`, saying(voice)])),
  };
}

function boxAround(boxes) {
  const drawn = boxes.filter((box) => box.width > 0 && box.height > 0);
  return {
    left: Math.min(...drawn.map((box) => box.left)),
    top: Math.min(...drawn.map((box) => box.top)),
    right: Math.max(...drawn.map((box) => box.right)),
    bottom: Math.max(...drawn.map((box) => box.bottom)),
  };
}

function drawnBox(name, element) {
  if (name === "Telefon") return boxAround([...element.querySelectorAll("*")].map((child) => child.getBoundingClientRect()));
  if (name !== "Überschrift" && name !== "Satz") return boxAround([element.getBoundingClientRect()]);
  const range = document.createRange();
  range.selectNodeContents(element);
  return boxAround([...range.getClientRects()]);
}

function inWindow(box) {
  return box.left >= -TOLERANCE_PX && box.top >= -TOLERANCE_PX && box.right <= innerWidth + TOLERANCE_PX && box.bottom <= innerHeight + TOLERANCE_PX;
}

function isUncovered(element) {
  const box = element.getBoundingClientRect();
  const steps = Array.from({ length: PROBE_STEPS - 1 }, (_unused, index) => (index + 1) / PROBE_STEPS);
  return steps.every((across) =>
    steps.every((down) => element.contains(document.elementFromPoint(box.left + box.width * across, box.top + box.height * down))),
  );
}

function seenParts(words) {
  const parts = Object.entries(partsOf(words)).filter(([, element]) => element);
  return Object.fromEntries(parts.map(([name, element]) => {
    const box = drawnBox(name, element);
    return [name, { box, inWindow: inWindow(box), uncovered: isUncovered(element) }];
  }));
}

function cutOffWhenScrolledTo(words) {
  const parts = Object.entries(partsOf(words)).filter(([, element]) => element);
  const cutOff = parts.filter(([name]) => name !== "Büste").filter(([name, element]) => {
    element.scrollIntoView({ block: "center", inline: "start", behavior: "instant" });
    const box = drawnBox(name, element);
    return !inWindow(box) || isClipped(element.parentElement, box);
  });
  return cutOff.map(([name]) => name);
}

function freezeFadingName(assistant) {
  const name = [...inScope("h1")[0].querySelectorAll("*")].findLast((element) => element.textContent.trim() === assistant);
  const fading = inScope("h1")[0].getAnimations({ subtree: true }).filter((animation) => animation.playState === "running" && animation.effect.target.contains(name));
  if (!name || fading.length === 0) return false;
  for (const animation of fading) animation.pause();
  return true;
}

function freezeAsSoonAsFading(assistant) {
  window.nameIsFrozen = false;
  const look = () => {
    window.nameIsFrozen = freezeFadingName(assistant);
    if (!window.nameIsFrozen) window.__testuhr.requestRealFrame(look);
  };
  look();
}

function logosShownIn(button) {
  return [...button.querySelectorAll("img, svg")].filter(isShown).length;
}

function visibleHeadlines() {
  return [...document.querySelectorAll("h1")].filter(isShown).map(shownText);
}

function runningAnimations() {
  const running = document.getAnimations().filter((animation) => animation.playState === "running");
  return running.filter(({ effect }) => !effect.target.closest("[data-geschichte]")).length;
}

function recordAppearance(words) {
  window.appearance = { firstFrameMs: null, shownMs: null };
  const look = (now) => {
    const { Kopf, Überschrift, Satz, Knopf, Telefon } = partsOf(words);
    if (document.querySelector(window.scopeUnderTest)) window.appearance.firstFrameMs ??= now;
    if ([Kopf, Überschrift, Satz, Knopf, Telefon].every((part) => part && opacityOf(part) >= FULLY_SHOWN)) window.appearance.shownMs = now;
    else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

const CONSTANTS = `const TOLERANCE_PX = ${TOLERANCE_PX};
const PROBE_STEPS = ${PROBE_STEPS};`;
const FUNCTIONS = [
  CONSTANTS, saying, described, partsOf, boxAround, drawnBox, inWindow, isUncovered, seenParts, cutOffWhenScrolledTo,
  ...CALLER_FUNCTIONS, freezeFadingName, freezeAsSoonAsFading, logosShownIn, visibleHeadlines, runningAnimations, recordAppearance,
];

function onStart(call) {
  return inPage(call, { functions: FUNCTIONS });
}

function ask(tab, call) {
  return tab.evaluate(onStart(call));
}

function partsIn(tab, lang) {
  return ask(tab, `seenParts(${JSON.stringify(WORDS[lang])})`);
}

async function openHome(tab) {
  assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
  assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
  await tab.settle();
}

async function chooseLanguage(tab, lang) {
  assert.ok(await tab.evaluate(clickByText("footer button", lang.toUpperCase())), `Im Fuß fehlt der Knopf „${lang.toUpperCase()}“`);
  await tab.settle();
}

function assertAllThere(parts, names, where) {
  assert.deepEqual(names.filter((name) => !parts[name]), [], `${where}: Auf dem Startbildschirm fehlt etwas`);
}

function assertInWindow(parts, names, where) {
  const outside = names.filter((name) => !parts[name].inWindow).map((name) => `${name} ${JSON.stringify(parts[name].box)}`);
  assert.deepEqual(outside, [], `${where}: Ohne Scrollen nicht ganz im Fenster`);
}

function overlap(one, other) {
  return Math.min(one.right, other.right) - Math.max(one.left, other.left) > TOLERANCE_PX && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > TOLERANCE_PX;
}

function assertNothingInFrontOf(parts, names, where) {
  assert.deepEqual(names.filter((name) => !parts[name].uncovered), [], `${where}: Etwas liegt darüber`);
  const pictures = ["Telefon", "Schild"];
  const touching = names.flatMap((name) => pictures.filter((picture) => overlap(parts[name].box, parts[picture].box)).map((picture) => `${picture} über ${name}`));
  assert.deepEqual(touching, [], `${where}: Text oder Knopf und Bild überschneiden sich`);
}

const ASSISTANTS_WITH_LOGO = 4;
const VOICES = ["Stimme 1", "Stimme 2", "Stimme 3"];
const COLUMN = ["Kopf", "Überschrift", "Satz", "Knopf", "Telefon"];
const ALL_PARTS = [...COLUMN, ...VOICES, "Büste", "Schild"];

async function showFirstVoice(tab, lang) {
  await ask(tab, `saying(${JSON.stringify(WORDS[lang].voices[0])}).scrollIntoView({ inline: "center", behavior: "instant" })`);
  await tab.evaluate(`scrollTo({ top: 0, behavior: "instant" })`);
}

function layoutTests(onShared) {
  for (const size of [LAPTOP, LARGE_SCREEN, TABLET_SIDEWAYS, LOW_WINDOW, WIDE_WINDOW]) {
    onShared(`${size.width}×${size.height}: Kopf, Überschrift, Satz, Knopf, Telefon, Büste mit Schild und die drei Stimmen passen zusammen in ein Fenster, und nichts verdeckt Satz oder Knopf`, size, async (tab) => {
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        const where = `${size.width}×${size.height}, ${lang}`;
        const parts = await partsIn(tab, lang);
        assertAllThere(parts, ALL_PARTS, where);
        assertInWindow(parts, ALL_PARTS, where);
        assertNothingInFrontOf(parts, ["Überschrift", "Satz", "Knopf"], where);
      }
      await tab.until("Die Büste ist geladen", onStart(`partsOf(${JSON.stringify(WORDS.de)})["Büste"].querySelector("img").naturalWidth > 0`));
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    });
  }

  onShared("1366×650: Überschrift und Knopf sind ohne Scrollen zu sehen, alles andere ist beim Scrollen vollständig da", LOW_LAPTOP, async (tab) => {
    for (const lang of ["en", "de"]) {
      await chooseLanguage(tab, lang);
      await tab.evaluate(`scrollTo({ top: 0, behavior: "instant" })`);
      const where = `1366×650, ${lang}`;
      const parts = await partsIn(tab, lang);
      assertAllThere(parts, ALL_PARTS, where);
      assertInWindow(parts, ["Überschrift", "Knopf"], where);
      assertNothingInFrontOf(parts, ["Überschrift", "Knopf"], where);
      assert.deepEqual(await ask(tab, `cutOffWhenScrolledTo(${JSON.stringify(WORDS[lang])})`), [], `${where}: auch beim Scrollen nie ganz zu sehen`);
    }
  });

  for (const size of STACKED_SIZES) {
    onShared(`${size.width}×${size.height}: Dieselben Teile stehen untereinander und passen zusammen in ein Fenster, auch Caesar mit Schild; zu den weiteren Stimmen wischt man`, size, async (tab) => {
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        const where = `${size.width}×${size.height}, ${lang}`;
        await showFirstVoice(tab, lang);
        const parts = await partsIn(tab, lang);
        assertAllThere(parts, ALL_PARTS, where);
        assertInWindow(parts, [...COLUMN, "Schild", "Stimme 1"], where);
        assertNothingInFrontOf(parts, ["Überschrift", "Satz", "Knopf"], where);
        const below = [["Kopf", "Überschrift"], ["Überschrift", "Satz"], ["Satz", "Knopf"], ["Knopf", "Telefon"], ["Telefon", "Stimme 1"]];
        const wrong = below.filter(([upper, lower]) => parts[lower].box.top < parts[upper].box.bottom - TOLERANCE_PX);
        assert.deepEqual(wrong.map(([upper, lower]) => `${lower} nicht unter ${upper}`), [], `${where}: Die Teile stehen nicht untereinander`);
        assert.deepEqual(await ask(tab, `cutOffWhenScrolledTo(${JSON.stringify(WORDS[lang])})`), [], `${where}: nie ganz zu sehen`);
      }
    });
  }

  for (const size of WIDER_THAN_TALL_SIZES) {
    onShared(`${size.width}×${size.height}: Ist das Fenster etwas breiter als hoch, steht das Telefon unter dem Satz und rechts neben dem Knopf, und alles passt zusammen in ein Fenster`, size, async (tab) => {
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        const where = `${size.width}×${size.height}, ${lang}`;
        await showFirstVoice(tab, lang);
        const parts = await partsIn(tab, lang);
        assertAllThere(parts, ALL_PARTS, where);
        assertInWindow(parts, [...COLUMN, "Schild", ...VOICES], where);
        assertNothingInFrontOf(parts, ["Überschrift", "Satz", "Knopf"], where);
        const below = [["Kopf", "Überschrift"], ["Überschrift", "Satz"], ["Satz", "Knopf"], ["Satz", "Telefon"], ["Telefon", "Stimme 1"]];
        const wrong = below.filter(([upper, lower]) => parts[lower].box.top < parts[upper].box.bottom - TOLERANCE_PX);
        assert.deepEqual(wrong.map(([upper, lower]) => `${lower} nicht unter ${upper}`), [], `${where}: Die Teile stehen nicht untereinander`);
        assert.ok(parts.Telefon.box.left >= parts.Knopf.box.right, `${where}: Das Telefon beginnt bei ${parts.Telefon.box.left} px, der Knopf endet erst bei ${parts.Knopf.box.right} px`);
      }
    });
  }

  for (const size of [TABLET, HALF_WINDOW]) {
    onShared(`${size.width}×${size.height}: Alle drei Stimmen stehen ganz im Fenster, ohne dass man wischt`, size, async (tab) => {
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        await showFirstVoice(tab, lang);
        assertInWindow(await partsIn(tab, lang), VOICES, `${size.width}×${size.height}, ${lang}`);
      }
    });
  }

  for (const size of [LAPTOP, HALF_WINDOW, PHONE]) {
    onShared(`${size.width}×${size.height}: Im Knopf „Assistenten verbinden“ sind die Logos aller vier Assistenten zu sehen`, size, async (tab) => {
      await chooseLanguage(tab, "en");
      assertAllThere(await partsIn(tab, "en"), ["Knopf"], `${size.width}×${size.height}`);
      assert.equal(await ask(tab, `logosShownIn(partsOf(${JSON.stringify(WORDS.en)}).Knopf)`), ASSISTANTS_WITH_LOGO);
    });
  }

  onShared("Auf einem winzigen Handy (320×454) liegt nichts auf dem Telefon", TINY_PHONE, async (tab) => {
    for (const lang of ["en", "de"]) {
      await chooseLanguage(tab, lang);
      const { Telefon } = await partsIn(tab, lang);
      assert.equal(Telefon.uncovered, true, `320×454, ${lang}: Etwas verdeckt das Telefon`);
    }
  });

  for (const size of [LAPTOP, TABLET]) {
    onShared(`${size.width}×${size.height}: Es gibt genau eine sichtbare h1, und sie nennt, wer anruft`, size, async (tab) => {
      await chooseLanguage(tab, "en");
      const headlines = await ask(tab, "visibleHeadlines()");
      assert.equal(headlines.length, 1, `Sichtbare h1: ${headlines.join(" | ") || "keine"}`);
      assert.match(headlines[0], /^Your (Claude|ChatGPT|Gemini|Muse) makes your calls\.$/);
    });
  }
}

async function assertCalling(tab, assistant) {
  const calling = await ask(tab, "({ headline: assistantInHeadline(), phone: assistantOnPhone() })");
  assert.deepEqual(calling, { headline: assistant, phone: assistant }, "Diesen Anrufer nennen Überschrift und Telefon");
}

async function openWithStoppedClock(tab) {
  await tab.uhr.anhalten();
  await openHome(tab);
  await untilFirstRing(tab);
}

function callerTests(inTab) {
  test("Nacheinander rufen Claude, ChatGPT, Gemini, Muse und wieder Claude an; Überschrift und Telefon nennen immer denselben, auch nach „DE“, und kein Name läuft unter das Telefon (1001×800, schmalste Aufteilung nebeneinander)", { timeout: ZEITGRENZE_MS }, () =>
    inTab(NARROWEST_SIDE_BY_SIDE, async (tab) => {
      await openWithStoppedClock(tab);
      await ask(tab, "watchAssistants()");
      let lang = "en";
      for (const assistant of ["Claude", "ChatGPT", "Gemini", "Muse", "Claude"]) {
        await assertCalling(tab, assistant);
        const parts = await partsIn(tab, lang);
        assertAllThere(parts, ["Überschrift", "Telefon"], assistant);
        assertNothingInFrontOf(parts, ["Überschrift"], `${assistant}, ${lang}`);
        assert.deepEqual(await ask(tab, "visibleHeadlines()"), [HEADLINE[lang](assistant)]);
        if (assistant === "ChatGPT") {
          await chooseLanguage(tab, "de");
          lang = "de";
          assert.deepEqual(await ask(tab, "visibleHeadlines()"), [HEADLINE.de("ChatGPT")], "„DE“ setzt den Assistenten zurück oder übersetzt die Überschrift nur halb");
        }
        await untilNextCall(tab);
      }
      const seen = await tab.evaluate("window.callsSeen");
      assert.deepEqual(seen.filter((call) => call.headline !== call.phone), [], "Überschrift und Telefon nannten verschiedene Assistenten");
      assert.deepEqual(seen.map((call) => call.headline), ["Claude", "ChatGPT", "Gemini", "Muse", "Claude", "ChatGPT"], "Die Assistenten riefen in falscher Reihenfolge an");
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    }));

  test("Dreht man das Handy ins Hochformat und zurück (1280 → 390 → 1280 px), während gerade ein neuer Name einblendet, wechseln Überschrift und Telefon danach weiter", { timeout: ZEITGRENZE_MS }, () =>
    inTab(LAPTOP, async (tab) => {
      await openWithStoppedClock(tab);
      await ask(tab, `freezeAsSoonAsFading("ChatGPT")`);
      await beginNextCall(tab);
      await tab.until("Der Name „ChatGPT“ blendet gerade ein", "window.nameIsFrozen");
      await tab.resize(PHONE);
      await untilNextCall(tab);
      await tab.resize(LAPTOP);
      await ask(tab, "watchAssistants()");
      await letCallsPass(tab, SEVERAL_CALLS);
      const seen = await tab.evaluate("window.callsSeen");
      assert.ok(seen.length >= SEVERAL_CALLS, `Nach der Rückkehr riefen an: ${seen.map((call) => call.headline).join(", ") || "niemand"}`);
      assert.deepEqual(seen.filter((call) => call.headline !== call.phone), [], "Überschrift und Telefon nannten verschiedene Assistenten");
    }));

  test("Mit „weniger Bewegung“ ruft sofort Claude an, es bleibt bei Claude, und nichts bewegt sich", { timeout: ZEITGRENZE_MS }, () =>
    inTab({ ...LAPTOP, reducedMotion: true }, async (tab) => {
      await tab.uhr.anhalten();
      await openHome(tab);
      await assertCalling(tab, "Claude");
      await ask(tab, "watchAssistants()");
      await untilFirstRing(tab);
      await letCallsPass(tab, SEVERAL_CALLS);
      assert.deepEqual(await tab.evaluate("window.callsSeen"), [{ headline: "Claude", phone: "Claude" }], "Trotz „weniger Bewegung“ wechselt der Assistent");
      assert.equal(await ask(tab, "runningAnimations()"), 0, "Trotz „weniger Bewegung“ läuft eine Animation");
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ liefen Animationen");
    }));
}

function failing(pattern) {
  return { answer: ({ url }) => (pattern.test(new URL(url).pathname) ? NO_ANSWER : null) };
}

function appearanceTests(inTab, origin) {
  const cases = {
    "Kommen die Bilder nie an": { neverArriving: IMAGES },
    "Kommen die Schriften nie an": { neverArriving: FONTS },
    "Schlagen Bilder und Schriften fehl": failing(IMAGES_AND_FONTS),
    "Laufen die Skripte nicht": failing(SCRIPTS),
  };
  for (const [what, { neverArriving, ...options }] of Object.entries(cases)) {
    test(`${what}, erscheint der Startbildschirm auf dem Handy trotzdem nach spätestens 2 Sekunden`, () =>
      inTab({ ...PHONE, ...options, beforeScripts: [onStart(`recordAppearance(${JSON.stringify(WORDS.en)})`)] }, async (tab) => {
        const held = neverArriving && tab.hold(neverArriving);
        await tab.cdp("Page.navigate", { url: `${origin()}${HOME}` });
        await tab.until("Der Startbildschirm ist erschienen", "window.appearance?.shownMs > 0");
        if (held) assert.ok(held.count() > 0, "Es wurde nichts zurückgehalten, der Test misst nichts");
        const { firstFrameMs, shownMs } = await tab.evaluate("window.appearance");
        assert.ok(shownMs - firstFrameMs <= LATEST_MS + SLOW_COMPUTER_MS, `Der Startbildschirm war erst nach ${Math.round(shownMs - firstFrameMs)} ms zu sehen`);
      }));
  }
}

describe("Startseite: Startbildschirm", { skip: SKIP }, () => {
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

  async function inTab(options, visit) {
    const tab = await browser.openTab(options);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  const { onShared, describePages } = sharedPages(async (size) => {
    const tab = await browser.openTab({ ...size, ...FAST_ANIMATIONS });
    await openHome(tab);
    return tab;
  });

  layoutTests(onShared);
  callerTests(inTab);
  appearanceTests(inTab, () => server.origin);
  describePages();
});
