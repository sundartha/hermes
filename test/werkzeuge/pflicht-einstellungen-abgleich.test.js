import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const WERKZEUG = join(WURZEL, "tools/pflicht-einstellungen.mjs");
const LISTE = "src/konfiguration/pflicht-einstellungen.json";
const EXIT_BEFUND = 1;
const PLATZHALTER = "lokaler-platzhalter-abgleich";
const ordner = [];

after(() => {
  for (const eintrag of ordner) rmSync(eintrag, { recursive: true, force: true });
});

const GRUNDSTAND = {
  liste: [
    { name: "PROBE_LOKAL_SCHLUESSEL", pflicht: ["produktion", "staging", "lokal"], zweck: "Probe für einen lokalen Pflichtschlüssel." },
    { name: "PROBE_STAGING_SCHLUESSEL", pflicht: ["staging"], zweck: "Probe für einen Staging-Pflichtschlüssel." },
    { name: "PROBE_ZUSATZ_SCHLUESSEL", pflicht: [], zweck: "Probe für einen Schlüssel einer Zusatzfunktion." },
  ],
  config: 'export const lokal = env.PROBE_LOKAL_SCHLUESSEL ?? "";\n',
  quellen: {
    "rohwerte-probe.ts": 'export const staging = textEnv(env.PROBE_STAGING_SCHLUESSEL, "");\nexport const zusatz = env.PROBE_ZUSATZ_SCHLUESSEL ?? "";\nexport const port = numEnv(env.PROBE_PORT, 3000);\n',
  },
  beispiel: [`PROBE_LOKAL_SCHLUESSEL=${PLATZHALTER}`, "PROBE_STAGING_SCHLUESSEL=       # SECRET (nie committen)", "PROBE_ZUSATZ_SCHLUESSEL=", "PROBE_PORT=3000"],
};

function schreibe(wurzel, pfad, inhalt) {
  mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
  writeFileSync(join(wurzel, pfad), inhalt);
}

function probeWurzel(stand) {
  const wurzel = mkdtempSync(join(tmpdir(), "pflicht-einstellungen-"));
  ordner.push(wurzel);
  schreibe(wurzel, LISTE, `${JSON.stringify(stand.liste, null, 2)}\n`);
  schreibe(wurzel, "src/config.ts", stand.config);
  for (const [datei, inhalt] of Object.entries(stand.quellen)) schreibe(wurzel, `src/konfiguration/${datei}`, inhalt);
  schreibe(wurzel, ".env.example", `# Beispielkonfiguration\n${stand.beispiel.join("\n")}\n`);
  return wurzel;
}

function abgleich(stand) {
  const lauf = spawnSync(process.execPath, [WERKZEUG, probeWurzel(stand)], { cwd: WURZEL, encoding: "utf8" });
  return { status: lauf.status, ausgabe: lauf.stdout + lauf.stderr };
}

function assertBefund(lauf, name, fall) {
  assert.equal(lauf.status, EXIT_BEFUND, `Erwartet: ${fall} endet mit Code 1. Ausgabe:\n${lauf.ausgabe}`);
  assert.match(lauf.ausgabe, new RegExp(`\\b${name}\\b`), `Erwartet: ${fall} nennt ${name}. Ausgabe:\n${lauf.ausgabe}`);
  assert.ok(!lauf.ausgabe.includes(PLATZHALTER), `Erwartet: die Ausgabe nennt keinen Wert aus .env.example. Ausgabe:\n${lauf.ausgabe}`);
}

function assertGruen(lauf, fall) {
  assert.equal(lauf.status, 0, `Erwartet: ${fall} endet mit Code 0. Ausgabe:\n${lauf.ausgabe}`);
}

test("Liste, Code und .env.example stimmen überein: der Abgleich endet mit Code 0", () => {
  assertGruen(abgleich(GRUNDSTAND), "ein stimmiger Stand");
});

test("(a) src/config.ts liest einen Namen ohne Standard, der nicht in der Liste steht: Code 1 mit dem Namen", () => {
  const config = `${GRUNDSTAND.config}export const neu = env.PROBE_UNGELISTET_CONFIG ?? "";\n`;
  assertBefund(abgleich({ ...GRUNDSTAND, config, beispiel: [...GRUNDSTAND.beispiel, "PROBE_UNGELISTET_CONFIG="] }), "PROBE_UNGELISTET_CONFIG", "ein ungelisteter Name in src/config.ts");
});

test("(a) eine Datei unter src/konfiguration/ liest mit textEnv einen Namen ohne Standard, der nicht in der Liste steht: Code 1 mit dem Namen", () => {
  const quellen = { ...GRUNDSTAND.quellen, "rohwerte-neu.ts": 'export const neu = textEnv(env.PROBE_UNGELISTET_TEXTENV, "");\n' };
  assertBefund(abgleich({ ...GRUNDSTAND, quellen, beispiel: [...GRUNDSTAND.beispiel, "PROBE_UNGELISTET_TEXTENV="] }), "PROBE_UNGELISTET_TEXTENV", "ein ungelisteter Name unter src/konfiguration/");
});

test("(a) ein ungelisteter Name mit Standard über numEnv ist kein Befund: Code 0", () => {
  const quellen = { ...GRUNDSTAND.quellen, "rohwerte-neu.ts": "export const frist = numEnv(env.PROBE_MIT_STANDARD, 30);\n" };
  assertGruen(abgleich({ ...GRUNDSTAND, quellen }), "ein ungelisteter Name mit Standard");
});

test("(b) ein Listeneintrag wird nirgends gelesen: Code 1 mit dem Namen", () => {
  const liste = [...GRUNDSTAND.liste, { name: "PROBE_NIE_GELESEN", pflicht: [], zweck: "Probe für einen Eintrag, den kein Code mehr liest." }];
  assertBefund(abgleich({ ...GRUNDSTAND, liste, beispiel: [...GRUNDSTAND.beispiel, "PROBE_NIE_GELESEN="] }), "PROBE_NIE_GELESEN", "ein ungelesener Listeneintrag");
});

test("(c) ein Listeneintrag wird mit nicht leerem Standard über ?? gelesen: Code 1 mit dem Namen", () => {
  const config = `${GRUNDSTAND.config}export const verdeckt = env.PROBE_ZUSATZ_SCHLUESSEL ?? "standard-verdeckt";\n`;
  assertBefund(abgleich({ ...GRUNDSTAND, config }), "PROBE_ZUSATZ_SCHLUESSEL", "ein Listeneintrag mit Textstandard über ??");
});

test("(c) ein Listeneintrag wird mit nicht leerem Standard über textEnv gelesen: Code 1 mit dem Namen", () => {
  const quellen = { "rohwerte-probe.ts": GRUNDSTAND.quellen["rohwerte-probe.ts"].replace('textEnv(env.PROBE_STAGING_SCHLUESSEL, "")', 'textEnv(env.PROBE_STAGING_SCHLUESSEL, "standard-verdeckt")') };
  assertBefund(abgleich({ ...GRUNDSTAND, quellen }), "PROBE_STAGING_SCHLUESSEL", "ein Listeneintrag mit Textstandard über textEnv");
});

test("(d) ein Listeneintrag fehlt in .env.example: Code 1 mit dem Namen", () => {
  const beispiel = GRUNDSTAND.beispiel.filter((zeile) => !zeile.startsWith("PROBE_ZUSATZ_SCHLUESSEL="));
  assertBefund(abgleich({ ...GRUNDSTAND, beispiel }), "PROBE_ZUSATZ_SCHLUESSEL", "ein Listeneintrag ohne Zeile in .env.example");
});

test("(e) ein Eintrag mit lokal in pflicht ist in .env.example leer: Code 1 mit dem Namen", () => {
  const beispiel = GRUNDSTAND.beispiel.map((zeile) => (zeile.startsWith("PROBE_LOKAL_SCHLUESSEL=") ? "PROBE_LOKAL_SCHLUESSEL=" : zeile));
  assertBefund(abgleich({ ...GRUNDSTAND, beispiel }), "PROBE_LOKAL_SCHLUESSEL", "ein leerer lokaler Pflichtwert");
});

test("(e) ein Eintrag mit lokal in pflicht, dessen Zeile nur einen Kommentar hinter # trägt, gilt als leer: Code 1 mit dem Namen", () => {
  const beispiel = GRUNDSTAND.beispiel.map((zeile) => (zeile.startsWith("PROBE_LOKAL_SCHLUESSEL=") ? "PROBE_LOKAL_SCHLUESSEL=   # SECRET (nie committen)" : zeile));
  assertBefund(abgleich({ ...GRUNDSTAND, beispiel }), "PROBE_LOKAL_SCHLUESSEL", "ein lokaler Pflichtwert, der nur aus einem Kommentar besteht");
});

test("der Abgleich auf dem echten Repo endet mit Code 0", () => {
  const lauf = spawnSync(process.execPath, ["tools/pflicht-einstellungen.mjs"], { cwd: WURZEL, encoding: "utf8" });
  assert.equal(lauf.status, 0, `Erwartet: Liste, Code und .env.example des Repos stimmen überein. Ausgabe:\n${lauf.stdout}${lauf.stderr}`);
});

test("die CI ruft den Abgleich als eigenen Schritt auf", () => {
  const ci = readFileSync(join(WURZEL, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /^\s+run: node tools\/pflicht-einstellungen\.mjs\s*$/m, "Erwartet: ein CI-Schritt mit run: node tools/pflicht-einstellungen.mjs");
});
