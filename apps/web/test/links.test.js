import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Window } from "happy-dom";
import { GATEWAY_URL, builtSite, removeBuild } from "./gebaute-seite.js";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const { workDir, distDir: DIST_DIR } = builtSite();
const FAILCLOSED_DIR = join(WEB_ROOT, "dist-test-failclosed");

process.env.PUBLIC_GATEWAY_URL = GATEWAY_URL;
const EXPECTED_LOGIN_URL = "https://app.sundartha.com/auth/login";

const PAGES = [
  "index.html",
  "so-funktionierts/index.html",
  "preise/index.html",
  "registrieren/index.html",
  "404.html",
  "impressum/index.html",
  "datenschutz/index.html",
  "agb/index.html",
  "kuendigen/index.html",
  "widerruf/index.html",
  "widerruf/rueckgaengig/index.html",
  "support/index.html",
  "minutenverbrauch/index.html",
  "legal/terms/index.html",
  "legal/privacy/index.html",
  "legal/imprint/index.html",
  "app/index.html",
  "app/bezahlen/index.html",
  "app/wuensche/index.html",
];
const SIGN_IN_AT_GATEWAY = "/auth/login";

function homeHasId(id) {
  return readFileSync(join(DIST_DIR, "index.html"), "utf8").includes(` id="${id}"`);
}

function routeExists(href) {
  const [path, anchor] = href.split("#");
  if (anchor !== undefined) return path === "/" && homeHasId(anchor);
  if (href === "/") return existsSync(join(DIST_DIR, "index.html"));
  const clean = href.replace(/^\//, "").replace(/\/$/, "");
  return (
    existsSync(join(DIST_DIR, clean, "index.html")) ||
    existsSync(join(DIST_DIR, `${clean}.html`))
  );
}

after(() => removeBuild(workDir));

function deadInPageAnchors(html) {
  const ids = new Set([...html.matchAll(/\sid="([^"]*)"/g)].map((match) => match[1]));
  const targets = [...html.matchAll(/href="#([^"]*)"/g)].map((match) => match[1]);
  return [...new Set(targets.filter((id) => id === "" || !ids.has(id)))];
}

test("kein toter In-Page-Anker (#product/#pricing) im Output", () => {
  assert.deepEqual(deadInPageAnchors('<a href="#product">x</a><a href="#">y</a>'), ["product", ""]);
  assert.deepEqual(deadInPageAnchors('<a href="#pricing">x</a><section id="pricing"></section>'), []);
  for (const page of PAGES) {
    const html = readFileSync(join(DIST_DIR, page), "utf8");
    const dead = deadInPageAnchors(html);
    assert.deepEqual(dead, [], `${page} enthaelt tote Anker: ${dead.map((id) => `#${id}`).join(", ")}`);
  }
});

const FILES_WITHOUT_ROUTE = ["/favicon.svg?v=3", "/favicon.ico?v=3", "/favicon-192.png?v=3", "/apple-touch-icon.png?v=3"];

function internalTargets(page) {
  const html = readFileSync(join(DIST_DIR, page), "utf8");
  const hrefs = [...html.matchAll(/href="(\/[^"]*)"/g)].map((match) => match[1]);
  const signInAllowed = page.startsWith("app/");
  return hrefs.filter((href) => !/^\/(assets|_astro)\//.test(href) && !FILES_WITHOUT_ROUTE.includes(href) && !(signInAllowed && href === SIGN_IN_AT_GATEWAY));
}

test("jeder interne href zeigt auf eine echte Route, LOGIN_URL oder mailto:", () => {
  for (const page of PAGES) {
    for (const href of internalTargets(page)) assert.ok(routeExists(href), `${page}: totes internes Ziel ${href}`);
  }
});

const ADDRESS_WITHOUT_SLASH =
  /(["'`])((?:https:\/\/sundartha\.com)?\/(?:de|datenschutz|impressum|agb|support|minutenverbrauch|kuendigen|widerruf|legal\/(?:imprint|privacy|terms))(?:[?#][^"'`]*)?)\1/g;

function addressesWithoutSlash(file, source) {
  const addresses = new Set([...source.matchAll(ADDRESS_WITHOUT_SLASH)].map(([, , address]) => address));
  return [...addresses].map((address) => `${file}: ${address}`);
}

function builtFiles(ending) {
  return readdirSync(DIST_DIR, { recursive: true }).filter((file) => file.endsWith(ending)).sort();
}

function htmlWithoutLegalWording(file) {
  const { document } = new Window({ settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  document.write(readFileSync(join(DIST_DIR, file), "utf8"));
  for (const wording of document.querySelectorAll(".rt-text")) wording.remove();
  return document.documentElement.outerHTML;
}

test("Jeder Link einer Seite nennt die Hauptadresse mit Schrägstrich am Ende, nur der Wortlaut der Rechtstexte ist ausgenommen", () => {
  const wrong = builtFiles(".html").flatMap((page) => addressesWithoutSlash(page, htmlWithoutLegalWording(page)));
  assert.deepEqual(wrong, [], `Diesen Links fehlt der Schrägstrich am Ende:\n${wrong.join("\n")}`);
});

test("Jeder Link, den erst ein Skript setzt (Sprachwechsel, Kundenbereich, Bezahlseite), nennt die Hauptadresse mit Schrägstrich am Ende", () => {
  const wrong = builtFiles(".js").flatMap((script) => addressesWithoutSlash(script, readFileSync(join(DIST_DIR, script), "utf8")));
  assert.deepEqual(wrong, [], `Diesen Links fehlt der Schrägstrich am Ende:\n${wrong.join("\n")}`);
});

test("gebaute Funnel-Seite verlinkt absolut auf den Gateway-Login (Build-Operate)", () => {
  const html = readFileSync(join(DIST_DIR, "index.html"), "utf8");
  assert.ok(
    html.includes(`href="${EXPECTED_LOGIN_URL}"`),
    `index: absoluter Login-Link ${EXPECTED_LOGIN_URL} fehlt im Output`,
  );
  assert.ok(
    !html.includes('href="/auth/login"'),
    "index: relativer /auth/login noch im Output (404-Gefahr)",
  );
});

test("Build ist fail-closed: ohne PUBLIC_GATEWAY_URL bricht er ab (kein stiller 404-Default)", () => {
  const env = { ...process.env };
  delete env.PUBLIC_GATEWAY_URL;
  let threw = false;
  let output = "";
  try {
    execFileSync("npx", ["astro", "build", "--outDir", FAILCLOSED_DIR], {
      cwd: WEB_ROOT,
      stdio: "pipe",
      env,
    });
  } catch (err) {
    threw = true;
    output = `${err.stderr || ""}${err.stdout || ""}${err.message || ""}`;
  } finally {
    rmSync(FAILCLOSED_DIR, { recursive: true, force: true });
  }
  assert.ok(threw, "Build haette ohne PUBLIC_GATEWAY_URL fehlschlagen muessen");
  assert.match(output, /PUBLIC_GATEWAY_URL/, "Build-Fehler nennt die fehlende Var nicht");
});

test("Pricing verspricht keine Mehrfach-Nummern (Q-ABO: ein Abo = eine Nummer)", () => {
  const html = readFileSync(join(DIST_DIR, "index.html"), "utf8");
  for (const claim of [
    /\b([2-9]|\d{2,})\s+phone numbers?\b/i,
    /\b([2-9]|\d{2,})\s+(Rufnummern|Nummern)\b/i,
  ]) {
    assert.ok(!claim.test(html), `preise: Mehrfach-Nummern-Versprechen (${claim}) im Output`);
  }
  const numberClaim = html.match(/\b(\d+)\s+(phone numbers?|Rufnummern?|Nummern?)\b/i);
  if (numberClaim) {
    assert.equal(numberClaim[1], "1", `preise: Nummernzahl ${numberClaim[0]} widerspricht Q-ABO`);
  }
});
