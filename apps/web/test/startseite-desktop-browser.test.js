import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { assertClean, assertClearOfCutout, clickByText, FAST_ANIMATIONS, findChrome, isShown, serveSite, shownText, startBrowser, UNKNOWN_ADDRESS, statusExpectedAt } from "./neue-seite-im-browser.js";
import { assertAmountsFit, assertNothingForbidden, assertOnlyLanguage, assertReadable, inPage, inScope } from "./startseite-im-browser.js";
import { CANCEL_BUTTON_LABEL_EN } from "../src/lib/subscribe.js";
import { WIDERRUF_LABEL } from "../src/lib/widerruf.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const HOME = "/";
const NOT_FOUND_PAGE = UNKNOWN_ADDRESS;
const INSIDE_EDGE_PX = 1;
const HALF = 2;

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const LOW_LAPTOP = Object.freeze({ width: 1366, height: 650 });
const LARGE_SCREEN = Object.freeze({ width: 1920, height: 1080 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const CAMERA_CUTOUT_PX = 47;
const PHONE_SIDEWAYS = Object.freeze({ width: 844, height: 390, cutout: CAMERA_CUTOUT_PX });
const PHONES = [{ width: 320, height: 568 }, { width: 390, height: 664 }];
const TABLET = Object.freeze({ width: 768, height: 1024 });
const TABLET_SIDEWAYS = Object.freeze({ width: 1024, height: 768 });
const SIZES_FOR_TEXTS = [TABLET, { width: 1093, height: 945 }, TABLET_SIDEWAYS, LAPTOP, LOW_LAPTOP];
const SIZES_FOR_AMOUNTS = [TABLET, TABLET_SIDEWAYS, LAPTOP, PHONE_SIDEWAYS];
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const SAME_IN_BOTH_LANGUAGES = ["Starter", "Plus", "Pro", "Claude", "ChatGPT", "Gemini", "Muse", "9:41", "Gaius J. Caesar"];
const TO = Object.freeze({
  en: { starter: `${APP}/app/bezahlen?tarif=starter&sprache=en`, plus: `${APP}/app/bezahlen?tarif=plus&sprache=en`, pro: `${APP}/app/bezahlen?tarif=business&sprache=en` },
  de: { starter: `${APP}/app/bezahlen?tarif=starter&sprache=de`, plus: `${APP}/app/bezahlen?tarif=plus&sprache=de`, pro: `${APP}/app/bezahlen?tarif=business&sprache=de` },
});
const PLANS = {
  en: [
    { button: "Choose Starter", href: TO.en.starter, says: ["STARTER €7.99 a month", "Prices include VAT. One-time setup fee: €2 Some destinations use more minutes."] },
    { button: "Choose Plus", href: TO.en.plus, says: ["PLUS RECOMMENDED €14.99 a month", "Prices include VAT. One-time setup fee: €2 Some destinations use more minutes."] },
    { button: "Choose Pro", href: TO.en.pro, says: ["PRO €27.99 a month", "Prices include VAT. One-time setup fee: €2 Some destinations use more minutes."] },
  ],
  de: [
    { button: "Starter wählen", href: TO.de.starter, says: ["STARTER 7,99 € im Monat", "Inkl. MwSt. Einmalige Setup-Gebühr: 2 € Manche Ziele verbrauchen mehr Minuten."] },
    { button: "Plus wählen", href: TO.de.plus, says: ["PLUS EMPFOHLEN 14,99 € im Monat", "Inkl. MwSt. Einmalige Setup-Gebühr: 2 € Manche Ziele verbrauchen mehr Minuten."] },
    { button: "Pro wählen", href: TO.de.pro, says: ["PRO 27,99 € im Monat", "Inkl. MwSt. Einmalige Setup-Gebühr: 2 € Manche Ziele verbrauchen mehr Minuten."] },
  ],
};
const PLAN_CARDS = "#preise article, #preise label";
const AMOUNTS = { en: ["€7.99", "€14.99", "€27.99"], de: ["7,99 €", "14,99 €", "27,99 €"] };
const PAGE_HEAD = {
  en: { title: "Hermes: Your AI assistant makes your calls", price: "€7.99" },
  de: { title: "Hermes: Dein KI-Assistent ruft für dich an", price: "7,99 €" },
};

function planCards() {
  return inScope("a").map((link) => {
    let card = link.parentElement;
    while (card && !card.querySelector("h1, h2, h3, h4")) card = card.parentElement;
    return { button: shownText(link), href: link.href, text: card ? shownText(card) : "" };
  });
}

function legalLinkSizes(labels) {
  const links = [...document.querySelectorAll("footer a")].filter(isShown);
  return labels.map((label) => {
    const link = links.find((candidate) => shownText(candidate).toLowerCase() === label.toLowerCase());
    return link ? getComputedStyle(link).fontSize : `„${label}“ fehlt`;
  });
}

function edgesOf(label, insidePx) {
  const link = inScope("a").find((candidate) => shownText(candidate) === label);
  if (!link) return null;
  link.scrollIntoView({ block: "center", behavior: "instant" });
  const box = link.getBoundingClientRect();
  return {
    oben: { left: box.left + box.width / HALF, top: box.top + insidePx },
    links: { left: box.left + insidePx, top: box.top + box.height / HALF },
  };
}

function catchClicks() {
  window.clickedLinks = [];
  document.addEventListener("click", (event) => {
    event.preventDefault();
    window.clickedLinks.push(event.target.closest("a")?.href ?? "kein Link");
  }, true);
}

const HOME_PAGE = [planCards, legalLinkSizes, edgesOf, catchClicks];

function onHomePage(call) {
  return inPage(call, { functions: HOME_PAGE });
}

function look(tab) {
  return tab.evaluate(onHomePage("({ ...whatIsShown(), cards: planCards() })"));
}

async function click(tab, { scope, label }) {
  assert.ok(await tab.evaluate(clickByText(scope, label)), `kein sichtbarer Knopf „${label}“ in ${scope}`);
  await tab.settle();
}

async function openPage(tab, path) {
  assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
}

async function lookIn(tab, lang) {
  await click(tab, { scope: "footer button", label: lang.toUpperCase() });
  return look(tab);
}

function assertPlans(seen, lang) {
  for (const plan of PLANS[lang]) {
    const card = seen.cards.find((candidate) => candidate.button.toLowerCase() === plan.button.toLowerCase());
    const buttons = seen.cards.map((candidate) => candidate.button).join(" | ");
    assert.ok(card, `Desktop-Startseite (${lang}): kein sichtbarer Tarifknopf „${plan.button}“ (gesehen: ${buttons || "keiner"})`);
    assert.equal(card.href, plan.href, `„${plan.button}“ führt auf die falsche Adresse`);
    for (const words of plan.says) assert.ok(card.text.includes(words), `Tarif zu „${plan.button}“ nennt nicht „${words}“, sondern: ${card.text}`);
  }
}

async function walkWithTab(tab) {
  const reached = [];
  const stops = await tab.evaluate(`document.querySelectorAll("a, button, input, textarea, summary, [tabindex]").length`);
  for (let step = 0; step <= stops; step += 1) {
    await tab.press("Tab");
    const current = await tab.evaluate(inPage("focused()"));
    if (current?.inside) reached.push(current);
    else if (reached.length > 0) break;
  }
  return reached;
}

function edgeClickTests(onHome) {
  for (const size of [LAPTOP, LARGE_SCREEN]) {
    test(`${size.width}×${size.height}: ein Mausklick knapp innerhalb des Rands eines Tarifknopfs öffnet dessen Link, auch wenn man die Taste hält`, () =>
      onHome(size, async (tab) => {
        await tab.evaluate(onHomePage("catchClicks()"));
        const opened = {};
        const expected = {};
        for (const { button, href } of PLANS.en) {
          for (const edge of ["oben", "links"]) {
            const edges = await tab.evaluate(onHomePage(`edgesOf(${JSON.stringify(button)}, ${INSIDE_EDGE_PX})`));
            assert.ok(edges, `kein sichtbarer Tarifknopf „${button}“`);
            await tab.evaluate("window.clickedLinks.length = 0");
            await tab.clickAt(edges[edge].left, edges[edge].top);
            opened[`${button}, Rand ${edge}`] = await tab.evaluate("window.clickedLinks");
            expected[`${button}, Rand ${edge}`] = [href];
          }
        }
        assert.deepEqual(opened, expected, "Klicks am Rand der Tarifknöpfe gehen verloren");
      }));
  }
}

function amountTests(onShared) {
  for (const size of SIZES_FOR_AMOUNTS) {
    onShared(`${size.width}×${size.height}: der Betrag jedes Tarifs steht auf einer Zeile innerhalb seiner Karte, auf Englisch und Deutsch`, size, async (tab) => {
      for (const lang of ["en", "de"]) {
        await lookIn(tab, lang);
        await assertAmountsFit(tab, { cards: PLAN_CARDS, amounts: AMOUNTS[lang], where: `${size.width}×${size.height}, ${lang}` });
      }
    });
  }
}

function frameTests({ onHome, onShared }) {
  for (const size of [LOW_LAPTOP, LARGE_SCREEN]) {
    test(`${size.width}×${size.height}: Kündigen und Widerrufen sind neben den Tarifen mindestens so groß geschrieben wie auf der Seite für unbekannte Adressen`, () =>
      onHome(size, async (tab) => {
        const labels = JSON.stringify([CANCEL_BUTTON_LABEL_EN, WIDERRUF_LABEL.en]);
        assertPlans(await look(tab), "en");
        const besidePlans = await tab.evaluate(onHomePage(`legalLinkSizes(${labels})`));
        await openPage(tab, NOT_FOUND_PAGE);
        const onNotFound = await tab.evaluate(onHomePage(`legalLinkSizes(${labels})`));
        assert.ok(onNotFound.every((fontSize) => fontSize.endsWith("px")), `Fuß von ${NOT_FOUND_PAGE}: ${onNotFound.join(", ")}`);
        const smaller = besidePlans.filter((fontSize, index) => !(parseFloat(fontSize) >= parseFloat(onNotFound[index])));
        assert.deepEqual(smaller, [], `Fuß von ${HOME}: kleiner geschrieben als auf ${NOT_FOUND_PAGE} (${onNotFound.join(", ")})`);
      }));
  }

  onShared("Seitentitel und Beschreibung sagen, was Hermes ist und ab welchem Preis, auf Englisch und Deutsch", LAPTOP, async (tab) => {
    for (const lang of ["en", "de"]) {
      const seen = await lookIn(tab, lang);
      assert.equal(seen.title, PAGE_HEAD[lang].title);
      assert.ok(seen.description.includes(PAGE_HEAD[lang].price), `Beschreibung nennt nicht „${PAGE_HEAD[lang].price}“, sondern: ${seen.description}`);
    }
  });

  test("zieht man das Fenster von 1280 auf 390 px und zurück, hat am Computer jeder Tarif genau einen Knopf und am Handy nur der gewählte", () =>
    onHome(LAPTOP, async (tab) => {
      const buttons = async () => (await look(tab)).cards.map(({ button }) => button).filter((button) => button.startsWith("Choose"));
      assert.deepEqual(await buttons(), ["Choose Starter", "Choose Plus", "Choose Pro"]);
      await tab.resize(PHONE);
      assert.deepEqual(await buttons(), ["Choose Plus"]);
      await tab.resize(LAPTOP);
      assert.deepEqual(await buttons(), ["Choose Starter", "Choose Plus", "Choose Pro"]);
    }));
}

describe("Startseite im Browser", { skip: SKIP }, () => {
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
    const tab = await browser.openTab({ ...options, ...FAST_ANIMATIONS });
    await openPage(tab, HOME);
    await click(tab, { scope: "[data-consent-root] button", label: "Necessary only" });
    return tab;
  }

  const { onShared, describePages } = sharedPages(openHome);

  async function onHome(options, visit) {
    const tab = await openHome(options);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  onShared("zeigt Starter, Plus und Pro mit Preis und Setup-Gebühr, die Knöpfe führen zum Bezahlen in der App, auf Englisch und Deutsch", LAPTOP, async (tab) => {
    assertPlans(await lookIn(tab, "en"), "en");
    assertPlans(await lookIn(tab, "de"), "de");
    await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
  });

  for (const size of SIZES_FOR_TEXTS) {
    onShared(`${size.width}×${size.height}: alle Texte sind auf Englisch und Deutsch vollständig lesbar`, size, async (tab) => {
      for (const lang of ["en", "de"]) {
        const seen = await lookIn(tab, lang);
        assertPlans(seen, lang);
        assertReadable(seen, `${size.width}×${size.height}, ${lang}`);
      }
    });
  }

  for (const size of PHONES) {
    onShared(`${size.width}×${size.height}: alle Texte sind auch am Handy auf Englisch und Deutsch vollständig lesbar`, size, async (tab) => {
      for (const lang of ["en", "de"]) {
        const seen = await lookIn(tab, lang);
        assertReadable(seen, `${size.width}×${size.height}, ${lang}`);
        assertOnlyLanguage(seen, lang, SAME_IN_BOTH_LANGUAGES);
      }
    });
  }

  onShared("Handy im Querformat (844×390): kein Text liegt unter der Kamera-Aussparung, auf Englisch und Deutsch", PHONE_SIDEWAYS, async (tab) => {
    for (const lang of ["en", "de"]) {
      const seen = await lookIn(tab, lang);
      assertPlans(seen, lang);
      assertClearOfCutout(seen, { path: `${HOME} (${lang})`, cutout: CAMERA_CUTOUT_PX });
    }
  });

  onShared("„DE“ und „EN“ stellen ohne Neuladen jeden sichtbaren Text und Vorlesetext um", LAPTOP, async (tab) => {
    for (const lang of ["de", "en"]) {
      const seen = await lookIn(tab, lang);
      assertPlans(seen, lang);
      assertOnlyLanguage(seen, lang, SAME_IN_BOTH_LANGUAGES);
    }
  });

  onShared("nennt in keiner Sprache eine Bewertungsnote oder Sterne", LAPTOP, async (tab) => {
    for (const lang of ["en", "de"]) {
      const seen = await lookIn(tab, lang);
      assertPlans(seen, lang);
      assertNothingForbidden(seen, lang);
    }
  });

  test("mit „weniger Bewegung“ steht alles sofort still da", () =>
    onHome({ ...LAPTOP, reducedMotion: true }, async (tab) => {
      assertPlans(await look(tab), "en");
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ laufen Animationen");
    }));

  test("mit „weniger Bewegung“ ist jeder Knopf mit Tab erreichbar und zeigt den Fokus", () =>
    onHome({ ...LAPTOP, reducedMotion: true }, async (tab) => {
      const expected = await tab.evaluate(inPage("controls()"));
      await tab.evaluate(`scrollTo({ top: 0, behavior: "instant" })`);
      const controlsReached = (await walkWithTab(tab)).filter((entry) => !entry.inStory);
      assert.deepEqual(controlsReached.map((entry) => entry.name), expected.map((entry) => entry.name), "Mit Tab sind nicht alle Bedienelemente der Reihe nach erreichbar");
      const unmarked = expected.filter((entry, index) => entry.look === controlsReached[index].look).map((entry) => entry.name);
      assert.deepEqual(unmarked, [], "Diese Bedienelemente zeigen den Fokus nicht");
    }));

  amountTests(onShared);
  edgeClickTests(onHome);
  frameTests({ onHome, onShared });
  describePages();
});
