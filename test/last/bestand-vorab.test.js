import assert from "node:assert/strict";
import { test } from "node:test";

import { teileVon } from "../../scripts/last/bestand-stufen.mjs";
import { artJobs, ladeLasttest } from "../helpers/lasttest-reihe.js";
import { workflow } from "../helpers/workflow-ausdruck.js";
import { ALTER_COMMIT, ERSATZ_SERVER, laufeMitAusliefern, MINUTE_MS, STAGING } from "./ausliefern-welt.js";
import { starteVorbereiten } from "./bestand-vorbereiten-welt.js";
import { DATENBANK_KENNWORT, statistikErlaubt } from "./bestand-welt.js";
import { laufend, PRODUKTION, SOLL_OHNE_GRENZEN, ZWEI_INSTANZEN } from "./staging-soll.js";
import { gruende, maengel, VOM_LETZTEN_LAUF } from "./staging-welt.js";
import { COMMIT, ZUGAENGE } from "./staging-zugaenge.js";

const ALT = Object.freeze({ commit: ALTER_COMMIT });
const FRIST_MS = 20 * MINUTE_MS;
const KOMMT_NIE = Infinity;
const HTTP_VERBOTEN = 403;
const TELEFONIE = "anrufe_nicht_belegt_ohne_echte_telefonie";
const GEHEIM = [ZUGAENGE.STAGING_STATUS_TOKEN, ZUGAENGE.STAGING_ERSATZ_ZUGANG, ZUGAENGE.STAGING_METRIK_TOKEN, ZUGAENGE.RENDER_API_KEY, DATENBANK_KENNWORT];
const TEILE_S1 = teileVon("S1").map(({ teil }) => teil);

const auftrag = (dienst) => ({ dienst, commit: COMMIT });
const auftraegeAn = ({ auftraege }) => auftraege.map(({ dienst, commit }) => ({ dienst, commit }));
const bereiteVorMitAusliefern = (t, fall) => laufeMitAusliefern(t, { starte: starteVorbereiten, ...fall });

function endeteOhneTeile(lauf) {
  assert.equal(lauf.teile, undefined, "es gibt keine Teile zum Anlegen, also entsteht kein Kunde");
  assert.ok(!lauf.datenbankSchritte.includes("gezählt"), "der Bestand wird nicht gezählt");
  assert.deepEqual(lauf.k6, []);
  for (const geheim of GEHEIM) assert.ok(!lauf.meldung.includes(geheim), `ein Geheimnis steht in: ${lauf.meldung}`);
  maengel(lauf.meldung);
}

function gabTeileAus(lauf) {
  assert.equal(lauf.meldung, undefined, "das Vorbereiten endet gruen");
  assert.deepEqual(lauf.teile, TEILE_S1);
}

for (const namen of [["STAGING_METRIK_TOKEN", "STAGING_DATENBANK_URL"], ...Object.keys(ZUGAENGE).map((name) => [name])]) {
  test(`Bestand Vorbereiten: fehlt ${namen.join(" und ")}, nennt eine Meldung genau das, und niemand bekommt eine Anfrage`, async (t) => {
    const lauf = await starteVorbereiten(t, { umgebung: Object.fromEntries(namen.map((name) => [name, "  "])) });
    endeteOhneTeile(lauf);
    const genannt = Object.keys(ZUGAENGE).filter((name) => new RegExp(`\\b${name}(?![A-Z])`).test(lauf.meldung));
    assert.deepEqual(genannt.toSorted(), namen.toSorted(), lauf.meldung);
    assert.deepEqual([lauf.angefragt, lauf.datenbankSchritte], [[], []], "weder Staging, Ersatz-Server, Servermesswerte und Render noch die Datenbank werden angesprochen");
  });
}

const ohneVerbindung = () => {
  throw new TypeError("fetch failed");
};
const ohneErweiterung = async (text) => {
  if (/pg_stat_statements(?!_reset)/.test(text)) throw Object.assign(new Error("fehlt"), { code: "58P01" });
  return statistikErlaubt();
};
const { MINUTEN_STARTER } = PRODUKTION;

for (const [name, fall, grund, genannt = []] of [
  ["sind die Servermesswerte nicht erreichbar", { staging: { metrik: ohneVerbindung } }, "metrik_nicht_erreichbar"],
  ["fehlt pg_stat_statements", { datenbank: { statistik: ohneErweiterung } }, "abfragen_erweiterung_fehlt"],
  ["stehen die Monatsminuten noch auf dem Wert der Produktion", { staging: { werte: { MINUTEN_STARTER } } }, "grenzwerte_unerwartet", ["MINUTEN_STARTER", SOLL_OHNE_GRENZEN.MINUTEN_STARTER, MINUTEN_STARTER]],
  ["laufen zwei Instanzen statt einer", { staging: { instanzen: ZWEI_INSTANZEN }, beiRender: { instanzen: laufend(2) } }, "instanzen_unerwartet", [1, 2]],
  ["ist bei Staging Auto-Deploy an", { beiRender: { dienst: { autoDeployTrigger: "commit" } } }, "autodeploy_an"],
]) {
  test(`Bestand Vorbereiten: ${name}, endet es mit Grund und Abhilfe, und es gibt keine Teile zum Anlegen`, async (t) => {
    const lauf = await starteVorbereiten(t, fall);
    endeteOhneTeile(lauf);
    assert.deepEqual(gruende(lauf.meldung), [grund]);
    for (const wert of genannt) assert.match(lauf.meldung, new RegExp(`(?<!\\w)${wert}(?!\\w)`));
  });
}

test("Bestand Vorbereiten: sind Servermesswerte nicht erreichbar und Monatsminuten falsch, nennt eine Meldung beides", async (t) => {
  const lauf = await starteVorbereiten(t, { staging: { metrik: ohneVerbindung, werte: { MINUTEN_STARTER } } });
  endeteOhneTeile(lauf);
  assert.deepEqual(gruende(lauf.meldung).toSorted(), ["grenzwerte_unerwartet", "metrik_nicht_erreichbar"]);
});

for (const [name, fall, dienste] of [
  ["laeuft Staging mit einem anderen Commit", { staging: { vorher: ALT } }, [STAGING]],
  ["laeuft der Ersatz-Server mit einem anderen Commit", { ersatz: { vorher: ALT } }, [ERSATZ_SERVER]],
  ["laufen beide mit einem anderen Commit", { staging: { vorher: ALT }, ersatz: { vorher: ALT } }, [ERSATZ_SERVER, STAGING]],
]) {
  test(`Bestand Vorbereiten: ${name}, liefert es ${dienste.join(" und dann ")} aus und gibt die Teile erst aus, wenn der Commit ueberall laeuft`, async (t) => {
    const lauf = await bereiteVorMitAusliefern(t, fall);
    gabTeileAus(lauf);
    assert.deepEqual(auftraegeAn(lauf), dienste.map(auftrag));
    const fertigUm = { [STAGING]: lauf.stagingFertigUm, [ERSATZ_SERVER]: lauf.ersatzFertigUm };
    for (const dienst of dienste) assert.ok(lauf.beimStart.um >= fertigUm[dienst], `${dienst} ist nach ${fertigUm[dienst]} ms fertig, die Teile kamen nach ${lauf.beimStart.um} ms`);
  });
}

test("Bestand Vorbereiten: laufen beide schon mit dem Commit, wird nichts ausgeliefert, und die Werte am Ersatz-Server bleiben stehen", async (t) => {
  const lauf = await bereiteVorMitAusliefern(t);
  gabTeileAus(lauf);
  assert.deepEqual([lauf.auftraege, lauf.endeUm], [[], 0], "kein Auftrag und kein Warten");
  assert.deepEqual(lauf.werteAmEnde, VOM_LETZTEN_LAUF);
});

for (const [name, fall, grund] of [
  ["sind die Servermesswerte nicht erreichbar", { metrik: ohneVerbindung }, "metrik_nicht_erreichbar"],
  ["telefoniert Staging echt", { staging: { vorher: { ...ALT, anrufe: "echt" } } }, TELEFONIE],
]) {
  test(`Bestand Vorbereiten mit altem Stand: ${name}, wird nichts ausgeliefert, weil das den Mangel nicht behebt`, async (t) => {
    const lauf = await bereiteVorMitAusliefern(t, { staging: { vorher: ALT }, ...fall });
    endeteOhneTeile(lauf);
    assert.deepEqual([lauf.auftraege, lauf.endeUm], [[], 0]);
    assert.deepEqual(gruende(lauf.meldung), [grund]);
  });
}

for (const [dienst, fall] of [
  [STAGING, { staging: { vorher: ALT, bauMs: KOMMT_NIE } }],
  [ERSATZ_SERVER, { ersatz: { vorher: ALT, bauMs: KOMMT_NIE } }],
]) {
  test(`Bestand Vorbereiten: meldet ${dienst} den Commit nach 20 Minuten nicht, endet es mit Dienst und Grund und ohne Teile`, async (t) => {
    const lauf = await bereiteVorMitAusliefern(t, fall);
    endeteOhneTeile(lauf);
    assert.deepEqual(auftraegeAn(lauf), [auftrag(dienst)]);
    assert.ok(lauf.endeUm >= FRIST_MS && lauf.endeUm <= FRIST_MS + MINUTE_MS, `gewartet hat es ${lauf.endeUm} ms`);
    assert.match(lauf.meldung, new RegExp(`\\b${dienst}\\b`));
  });
}

test("Bestand Vorbereiten: lehnt Render das Ausliefern ab, endet es sofort mit Dienst und HTTP-Status und ohne Teile", async (t) => {
  const ablehnung = () => Response.json({ message: "abgelehnt" }, { status: HTTP_VERBOTEN });
  const lauf = await bereiteVorMitAusliefern(t, { staging: { vorher: ALT }, beiRender: { ablehnung } });
  endeteOhneTeile(lauf);
  assert.equal(lauf.endeUm, 0);
  assert.match(lauf.meldung, new RegExp(`\\b${STAGING}\\b.*\\b${HTTP_VERBOTEN}\\b`));
});

test("SG-30 Bestand Vorbereiten: meldet Staging nach dem Ausliefern echte Telefonie, gibt es keine Teile zum Anlegen", async (t) => {
  const lauf = await bereiteVorMitAusliefern(t, { staging: { vorher: ALT, nachher: { anrufe: "echt" } } });
  endeteOhneTeile(lauf);
  assert.deepEqual(auftraegeAn(lauf), [auftrag(STAGING)]);
  assert.deepEqual(gruende(lauf.meldung), [TELEFONIE]);
});

test("Bestand Workflow: das Vorbereiten bekommt dieselben Zugaenge aus denselben Quellen wie jede Art des Lasttests", () => {
  const umgebungDes = ({ steps }, befehl) => {
    const { env } = steps.find(({ run }) => run?.includes(befehl)) ?? assert.fail(`kein Schritt startet ${befehl}`);
    return Object.fromEntries(Object.keys(ZUGAENGE).filter((name) => name !== "GITHUB_SHA").map((name) => [name, env[name]]));
  };
  const vorbereiten = umgebungDes(workflow("bestand.yml").jobs.vorbereiten, "node scripts/last/bestand.mjs vorbereiten");
  const jobs = artJobs(ladeLasttest());
  assert.ok(jobs.length > 0, "der Ablauf „Lasttest“ kennt die Arten gegen Staging");
  for (const { art, job } of jobs) assert.deepEqual(vorbereiten, umgebungDes(job, "node scripts/last/staging.mjs"), art);
});
