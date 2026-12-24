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
const WITHDRAW_HREF = "/widerruf";
const LABEL = { de: "Vertrag widerrufen", en: "Withdraw from contract" };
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
  { path: "/", langs: ["en", "de"] },
  { path: "/agb", langs: ["de"] },
  { path: "/datenschutz", langs: ["de"] },
  { path: "/impressum", langs: ["de"] },
  { path: "/support", langs: ["en"] },
  { path: "/kuendigen", langs: ["de"] },
  { path: "/registrieren", langs: ["en"] },
  { path: "/legal/terms", langs: ["en"] },
  { path: "/legal/privacy", langs: ["en"] },
  { path: "/legal/imprint", langs: ["en"] },
  { path: "/404", langs: ["en"] },
  { path: "/widerruf", langs: ["de", "en"] },
  { path: "/widerruf/rueckgaengig", langs: ["de", "en"] },
  { path: "/app/", langs: ["en", "de"] },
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
  { name: "angemeldet", answer: json(HTTP_OK, TENANT_STATE) },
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

function withdrawLinks({ document }) {
  return [...document.querySelectorAll("a")].filter(
    (link) => link.getAttribute("href") === WITHDRAW_HREF,
  );
}

function theWithdrawLink(page, where) {
  const links = withdrawLinks(page);
  assert.equal(
    links.length,
    1,
    `${where}: statt genau einem Link „Vertrag widerrufen“ auf ${WITHDRAW_HREF} gibt es ${links.length}`,
  );
  return links[0];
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

function hasBorder(style) {
  return ["Top", "Right", "Bottom", "Left"].some(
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

function isFullRow(window, element) {
  const style = window.getComputedStyle(element);
  if (style.display === "contents") return false;
  return (
    style.width === "100%" ||
    style.flexBasis === "100%" ||
    /^1 \/ -1$|span \d+/.test(style.gridColumn ?? "")
  );
}

function standsInOwnRow(window, link) {
  return ownBoxesOf(link).some((box) => isFullRow(window, box));
}

function targetHeightPx(window, element) {
  const style = window.getComputedStyle(element);
  return Math.max(parseFloat(style.minHeight) || 0, parseFloat(style.height) || 0);
}

for (const { path, langs } of PAGES) {
  for (const lang of langs) {
    test(`${path} (${lang}): im Fuß steht genau ein Link „${LABEL[lang]}“ auf ${WITHDRAW_HREF}`, async () => {
      const page = await openPage(path, { lang });
      try {
        const link = theWithdrawLink(page, path);
        assert.ok(link.closest("footer"), `${path}: der Link steht nicht im Fuß der Seite`);
        assert.ok(isShown(page.window, link), `${path}: der Link ist nicht sichtbar`);
        assert.equal(textOf(page.window, link), LABEL[lang]);
      } finally {
        await page.window.happyDOM.close();
      }
    });
  }
}

for (const { path } of PAGES) {
  test(`${path}: „Vertrag widerrufen“ steht in einem eigenen umrandeten Bereich, nicht in der Reihe mit AGB, Impressum, Datenschutz und Kündigung`, async () => {
    const page = await openPage(path, { lang: "de" });
    try {
      const link = theWithdrawLink(page, path);
      assert.ok(!link.closest(".flinks"), `${path}: der Link steht in der Linkreihe .flinks`);
      assert.ok(
        borderedAreaOf(page.window, link),
        `${path}: der Link hat keinen eigenen Rahmen, der nur ihn umschließt`,
      );
    } finally {
      await page.window.happyDOM.close();
    }
  });
}

for (const { path } of PAGES) {
  for (const viewport of VIEWPORTS) {
    test(`${path} ${viewport.name} (${viewport.width}×${viewport.height}): „Vertrag widerrufen“ ist sichtbar, lesbar${viewport.phone ? `, ${MIN_TOUCH_PX} px hoch und in eigener Zeile` : ""}`, async () => {
      const page = await openPage(path, { lang: "de", viewport });
      try {
        const link = theWithdrawLink(page, path);
        const { window } = page;
        assert.ok(isShown(window, link), `${path}: der Link ist nicht sichtbar`);
        assert.notEqual(
          window.getComputedStyle(link).display,
          "contents",
          `${path}: der Link hat keine eigene Fläche`,
        );
        const ratio = contrastOf(lookOf(window, link));
        assert.ok(
          ratio >= AA_NORMAL_TEXT,
          `${path}: Kontrast ${ratio.toFixed(RATIO_DECIMALS)} unter ${AA_NORMAL_TEXT}`,
        );
        if (viewport.phone) {
          const height = targetHeightPx(window, link);
          assert.ok(
            height >= MIN_TOUCH_PX,
            `${path}: Ziel nur ${height} px hoch statt mindestens ${MIN_TOUCH_PX} px`,
          );
          assert.ok(
            standsInOwnRow(window, link),
            `${path}: der Link teilt sich am Handy die Zeile mit anderen Links`,
          );
        }
      } finally {
        await page.window.happyDOM.close();
      }
    });
  }
}

for (const state of APP_STATES) {
  test(`Kundenbereich ${state.name}: „Vertrag widerrufen“ ist da, außerhalb des Inhalts und führt relativ auf ${WITHDRAW_HREF}`, async () => {
    const page = await openPage("/app/", {
      lang: "de",
      stateAnswer: state.answer,
      stateNeverArrives: state.stateNeverArrives,
    });
    try {
      const link = theWithdrawLink(page, "/app/");
      assert.ok(!link.closest("main"), "der Link hängt im Inhalt, der vom Ladezustand abhängt");
      assert.ok(isShown(page.window, link), "der Link ist nicht sichtbar");
      assert.equal(
        link.getAttribute("href"),
        WITHDRAW_HREF,
        "der Link führt nicht relativ auf dieselbe Adresse",
      );
      assert.equal(textOf(page.window, link), LABEL.de);
    } finally {
      await page.window.happyDOM.close();
    }
  });
}

test("Kundenbereich: „Vertrag widerrufen“ folgt dem Sprachumschalter DE/EN", async () => {
  const page = await openPage("/app/", { lang: "de" });
  try {
    const { window, document } = page;
    assert.equal(textOf(window, theWithdrawLink(page, "/app/")), LABEL.de);
    document.querySelector('button[data-lang="en"]').click();
    forgetStylesHappyDomCachedForOldLanguage(document);
    assert.equal(textOf(window, theWithdrawLink(page, "/app/")), LABEL.en);
    document.querySelector('button[data-lang="de"]').click();
    forgetStylesHappyDomCachedForOldLanguage(document);
    assert.equal(textOf(window, theWithdrawLink(page, "/app/")), LABEL.de);
  } finally {
    await page.window.happyDOM.close();
  }
});
