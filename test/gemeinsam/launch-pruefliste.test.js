import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { PFLICHT, bewerte, leseTabelle } from "../../scripts/launch-pruefliste.mjs";
import { ROOT } from "../helpers.js";

const SKRIPT = path.join(ROOT, "scripts", "launch-pruefliste.mjs");
const KOPF = "| Kennung | Punkt | Schwelle | Wert | Belegt am | Beleg | Anleitung |\n| --- | --- | --- | --- | --- | --- | --- |\n";
const SOLL = {
  Q1: ["≤ 0,5", "0,4", "—"],
  Q2: ["≤ 0", "0", "—"],
  Q3: ["≤ 120", "120", "—"],
  Q4: ["≤ 0", "0", "—"],
  Q5: ["≥ 20", "20", "—"],
  Q6: ["≤ 2000", "2000", "—"],
  Q7: ["≤ 2000", "10", "—"],
  Q8: ["≤ 30", "30", "—"],
  Q9: ["≥ 1", "1", "—"],
  Q10: ["≤ 8000", "8000", "—"],
  Q11: ["≥ 1", "1", "—"],
  N1: ["—", "", "docs/betrieb/notruf-n1.md"],
  N2: ["—", "", "docs/betrieb/notruf-n2.md"],
  N3: ["—", "", "docs/betrieb/notruf-n3.md"],
  N4: ["—", "", "docs/betrieb/notruf-n4.md"],
  R1: ["—", "", "docs/RUNBOOK-RESTORE.md"],
  K1: ["≥ 20", "20", "docs/betrieb/kontingente.md"],
  K2: ["≥ 20", "25", "docs/betrieb/kontingente.md"],
  K3: ["≥ 20", "20", "docs/betrieb/kontingente.md"],
  B1: ["≥ 1", "1", "docs/betrieb/bereitschaft.md"],
  G1: ["—", "", "docs/betrieb/geheimnis-tausch.md"],
};

function zeile(id, ueberschreibe = {}) {
  const [schwelle, wert, anleitung] = SOLL[id];
  const f = { schwelle, wert, datum: "2026-05-01", beleg: "Lauf 1", anleitung, ...ueberschreibe };
  return `| ${id} | Punkt | ${f.schwelle} | ${f.wert} | ${f.datum} | ${f.beleg} | ${f.anleitung} |`;
}

const zeilenMit = (aenderungen = {}, ohne = []) => Object.keys(SOLL).filter((id) => !ohne.includes(id)).map((id) => zeile(id, aenderungen[id]));
const listeMit = (aenderungen, ohne) => `${KOPF}${zeilenMit(aenderungen, ohne).join("\n")}\n`;

function ordnerMitAnleitungen() {
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "pruefliste-"));
  fs.mkdirSync(path.join(wurzel, "docs", "betrieb"), { recursive: true });
  for (const [, , anleitung] of Object.values(SOLL).filter(([, , anleitung]) => anleitung !== "—")) fs.writeFileSync(path.join(wurzel, anleitung), "x");
  return wurzel;
}

const WURZEL = ordnerMitAnleitungen();
const OHNE_ANLEITUNGEN = fs.mkdtempSync(path.join(os.tmpdir(), "pruefliste-leer-"));

const roteZeilen = (text, wurzel = WURZEL) =>
  bewerte(leseTabelle(text), { wurzel, heute: "2026-06-01" })
    .filter(({ grund }) => grund)
    .map(({ kennung, grund }) => `${kennung}: ${grund}`);

const EIN_PUNKT_ROT = [
  { fall: "ohne Datum", aenderung: { Q1: { datum: "" } }, rot: "Q1: Datum fehlt oder ist kein ISO-Datum" },
  { fall: "mit deutschem Datum", aenderung: { Q1: { datum: "01.05.2026" } }, rot: "Q1: Datum fehlt oder ist kein ISO-Datum" },
  { fall: "am 30. Februar belegt", aenderung: { Q1: { datum: "2026-02-30" } }, rot: "Q1: Datum ist kein echtes Datum" },
  { fall: "einen Tag nach heute belegt", aenderung: { Q1: { datum: "2026-06-02" } }, rot: "Q1: Datum liegt in der Zukunft" },
  { fall: "ohne Beleg", aenderung: { N1: { beleg: "" } }, rot: "N1: Beleg fehlt" },
  { fall: "mit Strich als Beleg", aenderung: { N1: { beleg: "—" } }, rot: "N1: Beleg fehlt" },
  { fall: "knapp über der Obergrenze", aenderung: { Q1: { wert: "0,6" } }, rot: "Q1: Wert 0,6 verfehlt Schwelle ≤ 0,5" },
  { fall: "knapp unter der Untergrenze", aenderung: { Q5: { wert: "19" } }, rot: "Q5: Wert 19 verfehlt Schwelle ≥ 20" },
  { fall: "mit Wort statt Zahl", aenderung: { Q1: { wert: "viel" } }, rot: "Q1: Wert nicht lesbar" },
  { fall: "ohne Wert", aenderung: { Q1: { wert: "" } }, rot: "Q1: Wert nicht lesbar" },
  { fall: "mit gelockerter Schwelle", aenderung: { Q5: { schwelle: "≥ 1" } }, rot: "Q5: Schwelle weicht von ≥ 20 ab" },
  { fall: "mit unlesbarer Schwelle", aenderung: { Q5: { schwelle: "ab 20" } }, rot: "Q5: Schwelle weicht von ≥ 20 ab" },
  { fall: "mit Schwelle, wo keine vorgesehen ist", aenderung: { N1: { schwelle: "≥ 1" } }, rot: "N1: Schwelle nicht vorgesehen" },
  { fall: "ohne Verweis auf die Anleitung", aenderung: { B1: { anleitung: "—" } }, rot: "B1: Anleitung muss docs/betrieb/bereitschaft.md sein" },
];

const LISTE_ROT = [
  { fall: "ohne den Punkt Q7", text: listeMit({}, ["Q7"]), rot: ["Q7: Punkt fehlt"] },
  { fall: "ohne einen einzigen Punkt", text: KOPF, rot: Object.keys(SOLL).map((id) => `${id}: Punkt fehlt`) },
  { fall: "mit doppeltem Punkt Q1", text: `${listeMit()}${zeile("Q1")}\n`, rot: ["Q1: doppelte Kennung"] },
  { fall: "mit unbekanntem Punkt X9", text: `${listeMit()}| X9 | a | — | | 2026-05-01 | b | — |\n`, rot: ["X9: unbekannte Kennung"] },
  { fall: "mit falschem Spaltennamen", text: listeMit().replace("Beleg |", "Quelle |"), rot: ["-: Spalten stimmen nicht"] },
  { fall: "mit zu kurzer Zeile", text: `${listeMit()}| Q1 | zu kurz |\n`, rot: ["-: kaputte Zeile: | Q1 | zu kurz |"] },
  { fall: "ohne Tabelle", text: "nur Text\n", rot: ["-: keine Tabelle"] },
  { fall: "ohne Trennzeile", text: `${KOPF.split("\n")[0]}\n${zeile("Q1")}\n`, rot: ["-: Trennzeile fehlt"] },
];

describe("Bewertung der Launch-Prüfliste", () => {
  for (const { fall, aenderung, rot } of EIN_PUNKT_ROT) {
    it(`ein Punkt ${fall} ist als einziger rot, mit Grund`, () => assert.deepEqual(roteZeilen(listeMit(aenderung)), [rot]));
  }

  for (const { fall, text, rot } of LISTE_ROT) {
    it(`eine Liste ${fall} ist rot, mit Grund`, () => assert.deepEqual(roteZeilen(text), rot));
  }

  it("fehlen die Anleitungsdateien, ist genau jeder Punkt mit Anleitung rot", () => {
    assert.deepEqual(roteZeilen(listeMit(), OHNE_ANLEITUNGEN), [
      "N1: Anleitungsdatei fehlt: docs/betrieb/notruf-n1.md",
      "N2: Anleitungsdatei fehlt: docs/betrieb/notruf-n2.md",
      "N3: Anleitungsdatei fehlt: docs/betrieb/notruf-n3.md",
      "N4: Anleitungsdatei fehlt: docs/betrieb/notruf-n4.md",
      "R1: Anleitungsdatei fehlt: docs/RUNBOOK-RESTORE.md",
      "K1: Anleitungsdatei fehlt: docs/betrieb/kontingente.md",
      "K2: Anleitungsdatei fehlt: docs/betrieb/kontingente.md",
      "K3: Anleitungsdatei fehlt: docs/betrieb/kontingente.md",
      "B1: Anleitungsdatei fehlt: docs/betrieb/bereitschaft.md",
      "G1: Anleitungsdatei fehlt: docs/betrieb/geheimnis-tausch.md",
    ]);
  });
});

function lauf(liste, extra = []) {
  const r = spawnSync(process.execPath, [SKRIPT, liste, ...extra], { encoding: "utf8" });
  return { code: r.status, aus: r.stdout + r.stderr };
}

function geschriebeneListe(ordner) {
  const liste = path.join(ordner, "liste.md");
  fs.writeFileSync(liste, listeMit());
  return liste;
}

describe("Programm launch-pruefliste", () => {
  it("vollständige Liste: Exit 0 und alle grün", () => {
    const { code, aus } = lauf(geschriebeneListe(path.join(WURZEL, "docs", "betrieb")));
    assert.equal(code, 0, aus);
    assert.deepEqual(aus.trim().split("\n"), Object.keys(SOLL).map((id) => `gruen ${id}`));
  });

  it("liegt die Liste woanders, ist sie rot mit Exit 1, bis --wurzel den Ordner der Anleitungen nennt", () => {
    const liste = geschriebeneListe(OHNE_ANLEITUNGEN);
    const ohneWurzel = lauf(liste);
    assert.equal(ohneWurzel.code, 1);
    assert.match(ohneWurzel.aus, /^rot N1 Anleitungsdatei fehlt/m);
    assert.equal(lauf(liste, ["--wurzel", WURZEL]).code, 0);
  });

  it("Prüflistendatei fehlt: Exit 2", () => {
    const { code, aus } = lauf(path.join(OHNE_ANLEITUNGEN, "gibt-es-nicht.md"));
    assert.equal(code, 2);
    assert.match(aus, /Prüfliste fehlt/);
  });
});

describe("mitgelieferte Prüfliste", () => {
  it("ist lesbar und nennt alle Pflicht-Kennungen", () => {
    const r = spawnSync(process.execPath, [SKRIPT], { encoding: "utf8" });
    assert.ok(r.status === 0 || r.status === 1);
    for (const id of Object.keys(PFLICHT)) assert.match(r.stdout, new RegExp(`^(rot|gruen) ${id}\\b`, "m"));
    assert.doesNotMatch(r.stdout + r.stderr, /Punkt fehlt|unbekannte Kennung|Spalten stimmen nicht/);
  });
});
