import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { builtSite, removeBuild } from "./gebaute-seite.js";

const ORIGIN = "https://sundartha.test";
const CONSENT_KEY = "hermes.consent";
const DEADLINE_MS = 10_000;
const POLL_MS = 10;
const STORED = 204;
const SERVER_DOWN = 503;
const BOTH_DECISIONS = 2;

const HOME = ["/", "index.html"];
const SUBPAGE = ["/kuendigen", join("kuendigen", "index.html")];
const DECISIONS = [
  ["Accept all", "all"],
  ["Necessary only", "necessary"],
  ["Save selection", "save"],
];

let workDir;
let distDir;

before(() => {
  ({ workDir, distDir } = builtSite());
});

after(() => {
  removeBuild(workDir);
});

function shown(window, element) {
  for (let node = element; node; node = node.parentElement) {
    if (window.getComputedStyle(node).display === "none") return false;
  }
  return true;
}

async function settle(window, ready) {
  const end = Date.now() + DEADLINE_MS;
  for (;;) {
    await window.happyDOM.waitUntilComplete();
    if (ready()) return;
    if (Date.now() > end) throw new Error(`Seite nicht binnen ${DEADLINE_MS} ms bereit`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function openPage(path, file, { answer = STORED, stored, ready = (root) => !root.hidden } = {}) {
  const window = new Window({
    url: `${ORIGIN}${path}`,
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
      },
      fetch: { virtualServers: [{ url: `${ORIGIN}/`, directory: distDir }] },
    },
  });
  const sent = [];
  window.fetch = async (url, { body }) => {
    sent.push({ url, ...JSON.parse(body) });
    return { ok: answer === STORED, status: answer };
  };
  if (stored) window.localStorage.setItem(CONSENT_KEY, stored);
  window.document.write(readFileSync(join(distDir, file), "utf8"));
  const root = window.document.querySelector("[data-consent-root]");
  assert.ok(root, `${path}: keine Cookie-Karte im Markup`);
  await settle(window, () => ready(root, sent) && window.document.styleSheets.length > 0);
  return { window, root, sent };
}

function click(window, root, action) {
  const button = root.querySelector(`[data-consent-action="${action}"]`);
  assert.ok(button, `Knopf ${action} fehlt`);
  button.click();
}

async function assertDecisionCloses([path, file], [name, action]) {
  const { window, root } = await openPage(path, file);
  try {
    assert.equal(shown(window, root), true, `${path}: Karte beim ersten Besuch nicht sichtbar`);
    const prefs = root.querySelector("[data-consent-prefs]");
    assert.equal(shown(window, prefs), false, `${path}: Einstellungen beim ersten Besuch schon offen`);
    if (action === "save") {
      click(window, root, "prefs");
      assert.equal(shown(window, prefs), true, `${path}: Einstellungen gehen nicht auf`);
    }
    click(window, root, action);
    assert.equal(shown(window, root), false, `${path}: Karte bleibt nach "${name}" sichtbar`);
  } finally {
    await window.happyDOM.close();
  }
}

async function assertSettingsReopen([path, file]) {
  const { window, root } = await openPage(path, file);
  try {
    click(window, root, "necessary");
    assert.equal(shown(window, root), false, `${path}: Karte nach Entscheidung noch sichtbar`);
    const opener = window.document.querySelector("[data-consent-open]");
    assert.ok(opener, `${path}: kein Cookie-settings-Knopf auf der Seite`);
    opener.click();
    assert.equal(shown(window, root), true, `${path}: Cookie settings oeffnet die Karte nicht`);
    const prefs = root.querySelector("[data-consent-prefs]");
    assert.equal(shown(window, prefs), true, `${path}: Cookie settings zeigt die Einstellungen nicht`);
  } finally {
    await window.happyDOM.close();
  }
}

test("Startseite: Accept all, Necessary only und Save selection schliessen die Cookie-Karte sichtbar", async () => {
  for (const decision of DECISIONS) await assertDecisionCloses(HOME, decision);
});

test("Unterseite: Accept all, Necessary only und Save selection schliessen die Cookie-Karte sichtbar", async () => {
  for (const decision of DECISIONS) await assertDecisionCloses(SUBPAGE, decision);
});

test("Hakt der Besucher in den Cookie-Einstellungen nichts an und drückt „Save selection“, erfährt der Server: keine Statistik, kein Marketing", async () => {
  const { window, root, sent } = await openPage(...HOME);
  try {
    click(window, root, "prefs");
    click(window, root, "save");
    await settle(window, () => sent.length > 0);
    assert.deepEqual(sent.map(logged), [{ statistics: false, marketing: false }]);
  } finally {
    await window.happyDOM.close();
  }
});

const PRIVACY_POLICIES = [
  { lang: "Deutsch", file: join("datenschutz", "index.html"), quoted: (name) => `„${name}“` },
  { lang: "Englisch", file: join("legal", "privacy", "index.html"), quoted: (name) => `“${name}”` },
];

const storedNames = ({ localStorage }) => [...Array(localStorage.length).keys()].map((index) => localStorage.key(index));

async function namesStoredByVisit() {
  const { window, root } = await openPage(...HOME);
  try {
    window.document.querySelector('footer button[data-lang="de"]').click();
    assert.notDeepEqual(storedNames(window), [], "Das Umschalten der Sprache legt nichts im lokalen Speicher ab, die Prüfung sucht nichts");
    click(window, root, "necessary");
    await settle(window, () => waitingIn(window) === 0);
    return storedNames(window);
  } finally {
    await window.happyDOM.close();
  }
}

test("Die Datenschutzerklärung nennt jeden Eintrag, den die Website beim Umschalten der Sprache und bei der Cookie-Entscheidung im Browser ablegt", async () => {
  const names = await namesStoredByVisit();
  for (const { lang, file, quoted } of PRIVACY_POLICIES) {
    const policy = readFileSync(join(distDir, file), "utf8").replaceAll("\u00AD", "");
    assert.deepEqual(names.filter((name) => !policy.includes(quoted(name))), [], `Diese Einträge fehlen in der Datenschutzerklärung (${lang})`);
  }
});

test("Startseite: Cookie settings im Footer oeffnet die Karte samt Einstellungen wieder", async () => {
  await assertSettingsReopen(HOME);
});

test("Unterseite: Cookie settings im Footer oeffnet die Karte samt Einstellungen wieder", async () => {
  await assertSettingsReopen(SUBPAGE);
});

const logged = ({ statistics, marketing }) => ({ statistics, marketing });
const storedConsent = ({ localStorage }) => localStorage.getItem(CONSENT_KEY);
const waitingIn = (window) => {
  const { unlogged } = JSON.parse(storedConsent(window));
  return unlogged.length;
};
const openSettings = ({ document }) => document.querySelector("[data-consent-open]").click();

test("Faellt der Server aus, kommen Zustimmung und Widerruf beim naechsten Seitenaufruf in dieser Reihenfolge an", async () => {
  const first = await openPage(...HOME, { answer: SERVER_DOWN });
  let stored;
  try {
    click(first.window, first.root, "all");
    await settle(first.window, () => first.sent.length === 1);
    openSettings(first.window);
    click(first.window, first.root, "necessary");
    await settle(first.window, () => first.sent.length === BOTH_DECISIONS);
    stored = storedConsent(first.window);
  } finally {
    await first.window.happyDOM.close();
  }
  const next = await openPage(...HOME, { stored, ready: (root, sent) => sent.length === BOTH_DECISIONS });
  try {
    await settle(next.window, () => waitingIn(next.window) === 0);
    assert.deepEqual(next.sent.map(logged), [
      { statistics: true, marketing: true },
      { statistics: false, marketing: false },
    ]);
    assert.equal(new Set(next.sent.map(({ id }) => id)).size, 1, "beide Entscheidungen tragen dieselbe Kennung");
  } finally {
    await next.window.happyDOM.close();
  }
});

test("Ist die Entscheidung angekommen, schickt der naechste Seitenaufruf nichts mehr", async () => {
  const first = await openPage(...HOME);
  let stored;
  try {
    click(first.window, first.root, "all");
    await settle(first.window, () => waitingIn(first.window) === 0);
    stored = storedConsent(first.window);
    assert.deepEqual(first.sent.map(logged), [{ statistics: true, marketing: true }]);
  } finally {
    await first.window.happyDOM.close();
  }
  const next = await openPage(...HOME, { stored, ready: () => true });
  try {
    await next.window.happyDOM.waitUntilComplete();
    assert.deepEqual(next.sent, []);
  } finally {
    await next.window.happyDOM.close();
  }
});
