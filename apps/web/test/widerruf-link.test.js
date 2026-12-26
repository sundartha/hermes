import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS, contrastOf } from "./kontrast.js";
import { isShown, textOf } from "./widerruf-seite.js";

const ORIGIN = "https://sundartha.test";
const STATE_PATH = "/api/self-service/state";
const LANG_STORAGE_NAME = "hermes.lang.v2";
const WITHDRAW = { href: "/widerruf", label: { de: "Vertrag widerrufen", en: "Withdraw from contract" } };
const CANCEL = { href: "/kuendigen", label: { de: "Verträge hier kündigen", en: "Cancel contracts here" } };
const LANGS = ["de", "en"];
const DEADLINE_MS = 10_000;
const POLL_MS = 10;
const MIN_TOUCH_PX = 44;
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_SERVER_ERROR = 500;

const DESKTOP = { name: "Rechner", width: 1280, height: 800, phone: false };
const PHONE = { name: "Handy", width: 375, height: 667, phone: true };
const PHONE_LANDSCAPE = { name: "Handy quer", width: 667, height: 375, phone: true };
const VIEWPORTS = [DESKTOP, PHONE, PHONE_LANDSCAPE];

const PAGES = [
  "/", "/agb", "/datenschutz", "/impressum", "/support", "/kuendigen", "/legal/terms", "/legal/privacy", "/legal/imprint",
  "/404", "/widerruf", "/widerruf/rueckgaengig", "/app/", "/app/bezahlen", "/app/nummer",
];

const TENANT_STATE = Object.freeze({
  hasCard: true,
  agent: { owner: "Probe", number: "+4930123456", numberStatus: "active" },
  subscription: {},
  calls: [],
});

const json = (status, body) => (window) =>
  new window.Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const SIGNED_OUT = json(HTTP_UNAUTHORIZED, { error: "unauthorized" });

const APP_STATES = [
  { name: "angemeldet ohne laufendes Abo", answer: json(HTTP_OK, TENANT_STATE) },
  { name: "abgemeldet", answer: SIGNED_OUT },
  { name: "gesperrt oder wartend", answer: json(HTTP_FORBIDDEN, { error: "forbidden" }) },
  { name: "Ladefehler", answer: json(HTTP_SERVER_ERROR, { error: "internal" }) },
  { name: "lädt noch", answer: () => new Promise(() => {}), stateNeverArrives: true },
];

let workDir;
let distDir;

before(() => {
  const env = { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://gateway.example" };
  ({ workDir, distDir } = buildSite(".widerruf-link-", "dist", { env }));
});

after(() => {
  removeBuild(workDir);
});

function htmlFileOf(path) {
  const file = path === "/404" ? join(distDir, "404.html") : join(distDir, path, "index.html");
  if (!existsSync(file)) throw new Error(`Die Website hat keine Seite ${path}`);
  return file;
}

function interceptor(stateAnswer, stateAsked) {
  return {
    async beforeAsyncRequest({ request, window }) {
      const url = new URL(request.url);
      if (url.origin !== ORIGIN) return new window.Response("");
      if (url.pathname !== STATE_PATH) return undefined;
      stateAsked.push(url.href);
      return stateAnswer(window);
    },
  };
}

async function until(what, ready) {
  const end = Date.now() + DEADLINE_MS;
  while (!ready()) {
    if (Date.now() > end) throw new Error(`Nach ${DEADLINE_MS} ms nicht eingetreten: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function openPage(
  path,
  { lang, viewport = DESKTOP, stateAnswer = SIGNED_OUT, stateNeverArrives = false } = {},
) {
  const stateAsked = [];
  const window = new Window({
    url: `${ORIGIN}${path}`,
    width: viewport.width,
    height: viewport.height,
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
      },
      fetch: {
        virtualServers: [{ url: `${ORIGIN}/`, directory: distDir }],
        interceptor: interceptor(stateAnswer, stateAsked),
      },
    },
  });
  Object.defineProperty(window.navigator, "language", { value: lang === "de" ? "de-DE" : "en-US" });
  window.localStorage.setItem(LANG_STORAGE_NAME, lang);
  window.document.write(readFileSync(htmlFileOf(path), "utf8"));
  if (stateNeverArrives)
    await until("Kundenbereich fragt seinen Zustand ab", () => stateAsked.length > 0);
  else await window.happyDOM.waitUntilComplete();
  await until("Stile der Seite geladen", () => window.document.styleSheets.length > 0);
  return { window, document: window.document };
}

function theLegalLink({ window, document }, { href, label }, { lang, where }) {
  const links = [...document.querySelectorAll("footer a")].filter((link) => textOf(window, link) === label[lang]);
  assert.equal(links.length, 1, `${where}: statt genau einem Link „${label[lang]}“ im Fuß gibt es ${links.length}`);
  const [link] = links;
  assert.ok(isShown(window, link), `${where}: „${label[lang]}“ ist nicht sichtbar`);
  assert.equal(link.getAttribute("href"), href, `${where}: „${label[lang]}“ führt auf ein falsches Ziel`);
  return link;
}

function forgetStylesHappyDomCachedForOldLanguage(document) {
  for (const element of document.querySelectorAll("body *")) {
    element.setAttribute("data-touched", "");
    element.removeAttribute("data-touched");
  }
}

function lookOf(window, element) {
  const own = window.getComputedStyle(element);
  const backdrop = [];
  for (let node = element.parentElement; node; node = node.parentElement) {
    backdrop.unshift(window.getComputedStyle(node).backgroundColor);
  }
  return { color: own.color, background: own.backgroundColor, backdrop };
}

const ringDrawnAsShadow = ({ boxShadow }) => /\binset\b/.test(boxShadow) && /\b1px\b/.test(boxShadow);

function hasBorder(style) {
  return ringDrawnAsShadow(style) || ["Top", "Right", "Bottom", "Left"].some(
    (side) =>
      style[`border${side}Style`] !== "none" &&
      style[`border${side}Style`] !== "" &&
      parseFloat(style[`border${side}Width`]) > 0,
  );
}

function ownBoxesOf(link) {
  const boxes = [];
  for (let node = link; node && !node.matches("footer"); node = node.parentElement) {
    const controls = [...node.querySelectorAll("a, button")].filter((control) => control !== link);
    if (controls.length > 0) break;
    boxes.push(node);
  }
  return boxes;
}

function borderedAreaOf(window, link) {
  return ownBoxesOf(link).find((box) => hasBorder(window.getComputedStyle(box))) ?? null;
}

function targetHeightPx(window, element) {
  const style = window.getComputedStyle(element);
  return Math.max(parseFloat(style.minHeight) || 0, parseFloat(style.height) || 0);
}

async function withPage(path, options, check) {
  const page = await openPage(path, options);
  try {
    await check(page);
  } finally {
    await page.window.happyDOM.close();
  }
}

for (const path of PAGES) {
  for (const lang of LANGS) {
    test(`${path} (${lang}): Im Fuß führt „${CANCEL.label[lang]}“ auf ${CANCEL.href} und „${WITHDRAW.label[lang]}“ auf ${WITHDRAW.href}, beides ohne Anmeldung`, () =>
      withPage(path, { lang }, async (page) => {
        for (const right of [CANCEL, WITHDRAW]) theLegalLink(page, right, { lang, where: path });
      }));
  }

  test(`${path}: „Vertrag widerrufen“ steht in einem eigenen umrandeten Bereich, nicht in der Reihe mit AGB, Impressum und Datenschutz`, () =>
    withPage(path, { lang: "de" }, async (page) => {
      const link = theLegalLink(page, WITHDRAW, { lang: "de", where: path });
      assert.ok(!link.closest("nav"), `${path}: der Link steht in der Reihe der übrigen Verweise`);
      assert.ok(borderedAreaOf(page.window, link), `${path}: der Link hat keinen eigenen Rahmen, der nur ihn umschließt`);
    }));

  for (const viewport of VIEWPORTS) {
    test(`${path} ${viewport.name} (${viewport.width}×${viewport.height}): „Vertrag widerrufen“ ist sichtbar, lesbar${viewport.phone ? ` und ${MIN_TOUCH_PX} px hoch` : ""}`, () =>
      withPage(path, { lang: "de", viewport }, async (page) => {
        const link = theLegalLink(page, WITHDRAW, { lang: "de", where: path });
        const ratio = contrastOf(lookOf(page.window, link));
        assert.ok(ratio >= AA_NORMAL_TEXT, `${path}: Kontrast ${ratio.toFixed(RATIO_DECIMALS)} unter ${AA_NORMAL_TEXT}`);
        const height = targetHeightPx(page.window, link);
        assert.ok(!viewport.phone || height >= MIN_TOUCH_PX, `${path}: Ziel nur ${height} px hoch statt mindestens ${MIN_TOUCH_PX} px`);
      }));
  }
}

for (const { name, answer, stateNeverArrives } of APP_STATES) {
  test(`Kundenbereich ${name}: Im Fuß führt „${CANCEL.label.de}“ auf ${CANCEL.href} und „${WITHDRAW.label.de}“ auf ${WITHDRAW.href}`, () =>
    withPage("/app/", { lang: "de", stateAnswer: answer, stateNeverArrives }, async (page) => {
      for (const right of [CANCEL, WITHDRAW]) theLegalLink(page, right, { lang: "de", where: "/app/" });
    }));
}

test("Kundenbereich: „Vertrag widerrufen“ folgt dem Sprachumschalter DE/EN", () =>
  withPage("/app/", { lang: "de" }, async (page) => {
    theLegalLink(page, WITHDRAW, { lang: "de", where: "/app/" });
    for (const lang of ["en", "de"]) {
      page.document.querySelector(`button[data-lang="${lang}"]`).click();
      forgetStylesHappyDomCachedForOldLanguage(page.document);
      theLegalLink(page, WITHDRAW, { lang, where: "/app/" });
    }
  }));
