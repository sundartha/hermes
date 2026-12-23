import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { STRINGS } from "../src/lib/i18n.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { SHELL_HTML } from "./rueckkehr-dom-shell.js";

const SHELL_RUNNER = fileURLToPath(new URL("./rueckkehr-dom-shell.js", import.meta.url));
const run = promisify(execFile);

const MENU = Object.freeze({
  en: ["01 Calls", "02 Settings", "03 Billing"],
  de: ["01 Anrufe", "02 Einstellungen", "03 Abrechnung"],
});
const ANCHORS = ["#anrufe", "#einstellungen", "#abrechnung"];
const TABLET_WIDTH = 980;
const PHONE_WIDTH = 390;

const STATE_WITH_NEWSLETTER = Object.freeze({
  accountEmail: "kunde@example.test",
  newsletter: { consent: true, consentAt: "2026-09-01T10:00:00.000Z" },
  newsletterRecipients: [{ email: "buero@example.test", status: "confirmed" }],
});

let distDir;
let workDir;

async function openDashboard(options) {
  const { stdout } = await run(process.execPath, [SHELL_RUNNER, distDir, "/app", JSON.stringify(options)]);
  return JSON.parse(stdout);
}

function translationKeys(html) {
  const texts = [...html.matchAll(/data-i18n="([^"]+)"/g)].map(([, key]) => key);
  const attributes = [...html.matchAll(/data-i18n-attr="([^"]+)"/g)].flatMap(([, pairs]) =>
    pairs.split(";").map((pair) => pair.split(":")[1].trim()),
  );
  return [...new Set([...texts, ...attributes])];
}

before(() => {
  ({ workDir, distDir } = buildSite(".dashboard-menue-", "dist-dashboard-menue"));
});

after(() => {
  removeBuild(workDir);
});

for (const lang of Object.keys(MENU)) {
  test(`Kundenbereich (${lang}): das Menü führt zu Anrufen, Einstellungen und Abrechnung, sonst nirgendwohin`, async () => {
    const { menu } = await openDashboard({ lang });
    assert.deepEqual(
      menu,
      MENU[lang].map((text, index) => ({ text, href: ANCHORS[index], sectionShown: true })),
    );
  });

  test(`Kundenbereich (${lang}): kein Newsletter-Angebot, auch wenn der Server noch Newsletter-Daten liefert`, async () => {
    const seen = await openDashboard({ lang, extraState: STATE_WITH_NEWSLETTER });
    assert.deepEqual(seen.errors, [], "Fehler beim Ausführen der Seite");
    assert.equal(seen.cardShown, true, "Abrechnungskarte nicht sichtbar");
    assert.equal(seen.cardStatus, STRINGS[lang].cardOnFile, "Abrechnungskarte nicht mit den Kundendaten gefüllt");
    assert.deepEqual(seen.wording.match(/.{0,40}newsletter.{0,40}/gi) ?? [], [], "Newsletter steht noch auf der Seite");
  });
}

for (const lang of Object.keys(MENU)) {
  test(`Kundenbereich (${lang}): das Wörterbuch kennt jeden Text, den die Seite übersetzt`, () => {
    const keys = translationKeys(readFileSync(join(distDir, SHELL_HTML), "utf8"));
    assert.ok(keys.includes("navBilling"), "Textschlüssel der Seite nicht gelesen");
    const missing = keys.filter((key) => !Object.hasOwn(STRINGS[lang], key));
    assert.deepEqual(missing, [], "Diese Texte erscheinen nicht in der gewählten Sprache");
  });
}

for (const width of [TABLET_WIDTH, PHONE_WIDTH]) {
  test(`Kundenbereich bei ${width} px Breite: das Menü füllt die Leiste ohne leere Spalte`, async () => {
    const { menuColumns } = await openDashboard({ width });
    assert.equal(menuColumns.replaceAll(" ", ""), `repeat(${ANCHORS.length},minmax(0,1fr))`);
  });
}
