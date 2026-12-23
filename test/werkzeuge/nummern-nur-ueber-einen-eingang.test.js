import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const NUMMERN = "nummern";
const EINGANG = "src/nummern/eingang.ts";
const EINGANG_FUER_TESTS = "^src/nummern/eingang\\.ts$";
const INNERE_DATEI = "src/nummern/probe.ts";
const ABRECHNUNG = "src/billing/contract-end-cleanup.ts";
const START = "src/server.js";
const NUMMERN_ABGLEICH = "src/nummern/nummern-abgleich.ts";
const NUMMERN_ORDNER = "src/nummern/";
const UMZUG = [
  { frueher: "src", jetzt: "src/nummern", namen: ["onboarding.ts", "release-reconcile.ts"] },
  { frueher: "src/telephony", jetzt: "src/nummern", namen: ["provisioning-geo.ts"] },
  { frueher: "src/billing", jetzt: "src/nummern", namen: ["nummern-abgleich.ts", "provision-trigger.ts"] },
  {
    frueher: "src/worker",
    jetzt: "src/nummern",
    namen: [
      "nummerntausch.ts",
      "provisioning.ts",
      "provisioning-abgleich.ts",
      "provisioning-lauf.ts",
      "provisioning-orchestrator.ts",
      "provisioning-vergabe.ts",
    ],
  },
  {
    frueher: "src/queue",
    jetzt: "src/nummern/queue",
    namen: ["registry.ts", "idempotency-key.ts", "takt-pruefung.ts", "zeitplan-frist.ts", "adapters/memory/queue.ts", "adapters/pgboss/queue.ts"],
  },
  { frueher: "src/elevenlabs", jetzt: "src/nummern", namen: ["inbound-trunk-beleg.ts", "nummern-port.ts", "nummern-registrierung.ts"] },
];
const pfadeIn = (ort) => UMZUG.flatMap((gruppe) => gruppe.namen.map((name) => `${gruppe[ort]}/${name}`));
const INNERE_DATEIEN = pfadeIn("jetzt");
const FRUEHERE_PFADE = pfadeIn("frueher");
const REGISTRIERUNG = "src/nummern/nummern-registrierung.ts";
const TRUNK_BELEG = "src/nummern/inbound-trunk-beleg.ts";
const FREMDE_NUTZER = [ABRECHNUNG, "src/anrufe/routen/voice.ts", "src/elevenlabs/registry.ts", "src/routes/api-inbox.ts", "src/wiring/web-login.js"];
const KANTEN_DER_BETRIEBSSKRIPTE = [
  `scripts/el-nummern-registrierung.mjs → ${REGISTRIERUNG}`,
  `scripts/iel-geheimnisse-conversation.mjs → ${REGISTRIERUNG}`,
  `scripts/iel-geheimnisse-setzen.mjs → ${REGISTRIERUNG}`,
  `scripts/iel-geheimnisse-setzen.mjs → ${TRUNK_BELEG}`,
  `scripts/iel-mess-anbieter.mjs → ${REGISTRIERUNG}`,
  `scripts/iel-mess.mjs → ${REGISTRIERUNG}`,
];
const NUTZT_VORHER = ["abrechnung", "elevenlabs"];
const QUELLTEXT = /\.(?:[cm]?js|ts)$/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'`]([^"'`]+)["'`]/g;
const LADESTELLE = /(?:\bfrom\b|\bimport\b|\brequire\s*\(|\bpathToFileURL\s*\(|\bnew\s+URL\s*\(|\bjoin\s*\(|\bresolve\s*\()([^\n]*)/g;
const PLATZHALTER = /\$\{[^}]*\}/g;
const ARGUMENTGRENZE = /["'`]\s*,\s*["'`]/g;
const VERKETTUNG = /["'`]\s*\+\s*["'`]/g;
const SRC_PFAD = /(?:^|[^\w.-])src\/([\w./-]+)/g;
const ENDUNGEN = ["", ".ts", ".js"];
const DIESE_DATEI = "test/werkzeuge/nummern-nur-ueber-einen-eingang.test.js";

const roh = echteKarte();
const karte = karteAus(roh);
const nummern = roh.bausteine.find((eintrag) => eintrag.baustein === NUMMERN);

const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

function befunde(importe) {
  const dateien = [...new Set(importe.flatMap(({ von, nach }) => [von, nach]))];
  return Object.values(bausteinPruefung(karte, { dateien, importe })).filter(Array.isArray).flat();
}

const keinEingangZeilen = (zeilen) => zeilen.filter((zeile) => zeile.includes(`ist kein Eingang von ${NUMMERN}`));

function ziel(datei, angabe) {
  if (!angabe.startsWith(".")) return null;
  const neben = normalize(join(dirname(datei), angabe));
  if (neben.startsWith("src/")) return neben;
  const vonWurzel = normalize(angabe);
  return vonWurzel.startsWith("src/") ? vonWurzel : null;
}

const git = (...argumente) => execFileSync("git", argumente, { cwd: WURZEL, encoding: "utf8" }).split("\n").filter(Boolean);
function pfadStueck(quelle) {
  const letztes = quelle.replace(/\/$/, "").split("/").pop();
  return letztes.replace(/\.[jt]s$/, "");
}
const pfadStuecke = (quellen) => [...new Set(quellen.map(pfadStueck))];
const DATEIEN_MIT_NUMMERN_PFADSTUECK = (() => {
  try {
    return git("grep", "--untracked", "-l", "-F", ...pfadStuecke(nummern.quellen).flatMap((stueck) => ["-e", stueck]), "--", "src", "scripts", "test");
  } catch (fehler) {
    if (fehler.status === 1) return [];
    throw fehler;
  }
})();
const QUELLDATEIEN = DATEIEN_MIT_NUMMERN_PFADSTUECK.filter((datei) => QUELLTEXT.test(datei));
const VORHANDENE_SRC_DATEIEN = new Set(git("ls-files", "src"));
const INHALTE = new Map();

function inhalt(datei) {
  if (!INHALTE.has(datei)) INHALTE.set(datei, readFileSync(join(WURZEL, datei), "utf8"));
  return INHALTE.get(datei);
}

function zusammengesetzt(ausdruck) {
  return ausdruck.replace(PLATZHALTER, "").replace(ARGUMENTGRENZE, "/").replace(VERKETTUNG, "");
}

function geladenePfade(text, vorhanden) {
  const stellen = [...text.matchAll(LADESTELLE)].map(([, rest]) => zusammengesetzt(rest));
  const pfade = stellen.flatMap((stelle) => [...stelle.matchAll(SRC_PFAD)].map(([, rest]) => `src/${rest.replace(/[./]+$/, "")}`));
  return pfade.flatMap((pfad) => ENDUNGEN.map((endung) => pfad + endung).filter((kandidat) => vorhanden.has(kandidat)).slice(0, 1));
}

const amEingangVorbei = (pfade) => pfade.filter((nach) => nach !== EINGANG && bausteinVon(nach) === NUMMERN);

function importZiele(datei) {
  return [...inhalt(datei).matchAll(IMPORT)].map(([, angabe]) => ziel(datei, angabe));
}

function zusammengesetztAusserhalbDesBereichs() {
  return QUELLDATEIEN
    .filter((datei) => datei !== DIESE_DATEI && !(datei.startsWith("src/") && bausteinVon(datei) === NUMMERN))
    .flatMap((datei) => amEingangVorbei(geladenePfade(inhalt(datei), VORHANDENE_SRC_DATEIEN)).map((nach) => `${datei} → ${nach}`));
}

test("Nummern-Eingang: der Baustein nummern hat in der echten Karte genau den einen Eingang src/nummern/eingang.ts", () => {
  assert.deepEqual(nummern.eingaenge, [EINGANG], `erwartet genau einen Eingang ${EINGANG}, bekommen: ${JSON.stringify(nummern.eingaenge)}`);
});

test("Nummern-Eingang: der Eingang liegt im Ordner src/nummern/ und gehört zu nummern", () => {
  assert.equal(bausteinVon(EINGANG), NUMMERN, `${EINGANG} muss zum Baustein nummern gehören`);
  assert.equal(bausteinVon(INNERE_DATEI), NUMMERN, `${INNERE_DATEI} muss über den Ordner src/nummern/ zu nummern gehören`);
});

test("Nummern-Eingang: der Baustein nummern besteht genau aus dem Ordner src/nummern/", () => {
  assert.deepEqual(nummern.quellen, [NUMMERN_ORDNER], `quellen von nummern nennt nur ${NUMMERN_ORDNER}`);
});

test("Nummern-Eingang: alle Nummern-Dateien liegen mit unverändertem Namen unter src/nummern/ und nicht mehr am früheren Ort", () => {
  const vorhanden = (pfad) => existsSync(join(WURZEL, pfad));
  assert.deepEqual(INNERE_DATEIEN.filter((pfad) => !vorhanden(pfad)), [], `diese Dateien fehlen noch unter ${NUMMERN_ORDNER}`);
  assert.deepEqual(FRUEHERE_PFADE.filter(vorhanden), [], "diese Dateien liegen noch am früheren Ort");
});

test("Nummern-Eingang: importiert die Abrechnung eine andere Datei des Bereichs, meldet die Prüfung „ist kein Eingang von nummern“", () => {
  const zeilen = keinEingangZeilen(befunde([{ von: ABRECHNUNG, nach: INNERE_DATEI }]));
  assert.equal(zeilen.length, 1, `erwartet genau einen Befund „ist kein Eingang von nummern“ für ${ABRECHNUNG} → ${INNERE_DATEI}, bekommen: ${JSON.stringify(zeilen)}`);
});

test("Nummern-Eingang: Nummernregistrierung und Trunk-Beleg sind für jeden anderen Baustein außer start gesperrt", () => {
  for (const nach of [REGISTRIERUNG, TRUNK_BELEG, "src/nummern/nummern-port.ts"]) {
    const offen = FREMDE_NUTZER.filter((von) => keinEingangZeilen(befunde([{ von, nach }])).length !== 1);
    assert.deepEqual(offen, [], `${nach} erreichen andere Bausteine nur über ${EINGANG}`);
  }
});

test("Nummern-Eingang: ein Import des Eingangs ist kein Befund „ist kein Eingang von nummern“", () => {
  assert.deepEqual(keinEingangZeilen(befunde([{ von: START, nach: EINGANG }])), []);
});

test("Nummern-Eingang: Tests erreichen den Bereich nur über den Eingang", () => {
  const muster = (roh.testEingaenge ?? []).map((eintrag) => new RegExp(eintrag));
  assert.ok(roh.testEingaenge.includes(EINGANG_FUER_TESTS), `testEingaenge nennt ${EINGANG_FUER_TESTS}`);
  const offen = [...INNERE_DATEIEN, ...FRUEHERE_PFADE].filter((datei) => muster.some((eintrag) => eintrag.test(datei)));
  assert.deepEqual(offen, [], "kein Muster in testEingaenge öffnet eine innere Datei des Bereichs nummern für Tests");
});

test("Nummern-Eingang: die Altlast abrechnung → nummern ist gestrichen", () => {
  const paar = roh.altlast.filter(({ von, nach }) => von === "abrechnung" && nach === NUMMERN);
  assert.deepEqual(paar, [], "erwartet keine Altlast abrechnung → nummern mehr in tools/bausteine.json");
});

test("Nummern-Eingang: nummern nutzt nichts Neues", () => {
  const neu = nummern.nutzt.filter((baustein) => !NUTZT_VORHER.includes(baustein));
  assert.deepEqual(neu, [], `erwartet höchstens ${NUTZT_VORHER.join(", ")} in nutzt von nummern, neu dazugekommen: ${neu.join(", ")}`);
});

test("Nummern-Eingang: die 16 Verstöße tests-nur-ueber-eingaenge auf Nummern-Dateien von master sind weg, kein Test importiert eine Nummern-Datei außer dem Eingang", () => {
  const muster = roh.testEingaenge.map((eintrag) => new RegExp(eintrag));
  const verbotenFuerTests = (nach) => bausteinVon(nach) === NUMMERN && !muster.some((eintrag) => eintrag.test(nach));
  const verbotenDurch = (datei) => importZiele(datei).filter((nach) => nach && verbotenFuerTests(nach)).map((nach) => `${datei} → ${nach}`);
  const testdateien = QUELLDATEIEN.filter((datei) => datei.startsWith("test/"));
  const verstoesse = testdateien.flatMap(verbotenDurch);
  assert.deepEqual(verstoesse, [], `erwartet keinen Verstoß tests-nur-ueber-eingaenge auf Dateien von nummern, gefunden ${verstoesse.length}: ${verstoesse.slice(0, 10).join(", ")}`);
});

test("Nummern-Eingang: den Tageslauf runNummernAbgleich bezieht außerhalb von src/nummern/ niemand an src/nummern/eingang.ts vorbei", () => {
  const vorbei = QUELLDATEIEN
    .filter((datei) => !datei.startsWith(NUMMERN_ORDNER) && importZiele(datei).includes(NUMMERN_ABGLEICH));
  assert.deepEqual(vorbei, [], `erwartet keinen direkten Import von ${NUMMERN_ABGLEICH} außerhalb von ${NUMMERN_ORDNER}, gefunden: ${vorbei.join(", ")}`);
});

test("Nummern-Eingang: der Eingang reicht den Tageslauf runNummernAbgleich, die Bestellung bezahlter Nummern und die Freigabe nummernFreigabe weiter", async () => {
  const eingang = await import("../../src/nummern/eingang.ts");
  assert.equal(typeof eingang.runNummernAbgleich, "function", "src/nummern/eingang.ts reicht runNummernAbgleich weiter");
  assert.equal(typeof eingang.requestNumberForPaidTenant, "function", "src/nummern/eingang.ts reicht requestNumberForPaidTenant weiter");
  assert.equal(typeof eingang.resolveProvisionRetry, "function", "src/nummern/eingang.ts reicht resolveProvisionRetry weiter");
  assert.equal(typeof eingang.nummernFreigabe?.gebeFehlgeschlageneNummernFrei, "function", "nummernFreigabe enthält gebeFehlgeschlageneNummernFrei");
  assert.equal(typeof eingang.nummernFreigabe?.releaseTenantNumbersOnErase, "function", "nummernFreigabe enthält releaseTenantNumbersOnErase");
});

const VORHANDEN = new Set(["src/nummern/eingang.ts", "src/nummern/queue/adapters/memory/queue.ts", "src/nummern/provisioning.ts", "src/nummern/queue/registry.ts"]);

test("Nummern-Eingang: ein Kindskript, das eine Nummern-Datei über einen Template-Pfad mit Platzhalter lädt, zählt als Import am Eingang vorbei", () => {
  const kindskript = "const skript = `import { makeMemoryQueue } from \"${WURZEL}/src/nummern/queue/adapters/memory/queue.ts\";`;";
  assert.deepEqual(amEingangVorbei(geladenePfade(kindskript, VORHANDEN)), ["src/nummern/queue/adapters/memory/queue.ts"]);
});

test("Nummern-Eingang: ein mit join aus Teilen zusammengesetzter Pfad auf eine Nummern-Datei zählt als Import am Eingang vorbei", () => {
  const ladung = 'const modul = await import(pathToFileURL(join(WURZEL, "src", "nummern", "provisioning.ts")).href);';
  assert.deepEqual(amEingangVorbei(geladenePfade(ladung, VORHANDEN)), ["src/nummern/provisioning.ts"]);
});

test("Nummern-Eingang: ein mit + verketteter Pfad ohne Endung auf eine Nummern-Datei zählt als Import am Eingang vorbei", () => {
  const ladung = 'const modul = resolve(WURZEL, "src/nummern/queue/" + "registry");';
  assert.deepEqual(amEingangVorbei(geladenePfade(ladung, VORHANDEN)), ["src/nummern/queue/registry.ts"]);
});

test("Nummern-Eingang: ein zusammengesetzter Pfad auf den Eingang und ein Pfad als Kartendatum sind kein Import am Eingang vorbei", () => {
  const text = [
    'const eingang = pathToFileURL(join(WURZEL, "src", "nummern", "eingang.ts")).href;',
    'const kante = { von: "src/nummern/provisioning.ts", nach: "src/elevenlabs/registry.ts" };',
  ].join("\n");
  assert.deepEqual(amEingangVorbei(geladenePfade(text, VORHANDEN)), []);
});

test("Nummern-Eingang: am Eingang vorbei laden nur die fünf Betriebsskripte Nummernregistrierung und Trunk-Beleg, sonst kein Code in src/, scripts/ oder test/", () => {
  const vorbei = zusammengesetztAusserhalbDesBereichs();
  assert.deepEqual(
    vorbei.toSorted(),
    KANTEN_DER_BETRIEBSSKRIPTE.toSorted(),
    `Der Eingang lädt Speicher und Abrechnung, die Betriebsskripte dürfen das nicht und laden deshalb genau diese Dateien direkt. Jeder andere Code nimmt ${EINGANG}`,
  );
});
