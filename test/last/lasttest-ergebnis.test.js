import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { test } from "node:test";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { umgebungImSchritt } from "../helpers/lasttest-reihe.js";
import { ABGEBROCHEN, GRUEN, ROT, laufendeSchritte, textMitAusdruecken } from "../helpers/workflow-ausdruck.js";
import { fahreEchtenLastlaufSchritt, GUTE_MESSUNG } from "./lasttest-lauf-welt.js";
import { DATENBANK_ID, RENDER_GEHEIM } from "./render-metriken.js";
import { COMMIT } from "./staging-zugaenge.js";

const K6_BEENDET_DEN_LAUF = ["sh", "-c", "kill -9 $PPID"];
const letzteZeile = (text) => {
  const zeilen = text.trim().split("\n");
  return zeilen.at(-1);
};
const lies = (datei) => JSON.parse(readFileSync(datei, "utf8"));

function abgelegt({ ablauf, job, lage, ordner }, status) {
  const env = umgebungImSchritt({ ablauf, job, schritt: {} }, lage);
  const ablagen = laufendeSchritte(job, { ...lage, env }, status).filter(({ uses }) => uses?.startsWith("actions/upload-artifact@"));
  return ablagen.map(({ with: angaben }) => {
    const text = (wert) => textMitAusdruecken(wert, { ...lage, env }, status);
    const zeilen = text(angaben.path).trim().split("\n");
    return { name: text(angaben.name), ersetztFrueheres: text(angaben.overwrite) === "true", pfade: zeilen.map((zeile) => resolve(ordner, zeile.trim())) };
  });
}

function pruefeArtefakt(lauf, status, { art, dateien }) {
  const [ablage, ...weitere] = abgelegt(lauf, status);
  assert.deepEqual([ablage?.name, weitere], [`lasttest-${art}`, []]);
  assert.ok(ablage.ersetztFrueheres, "ein zweiter Versuch darf nicht am Artefakt des ersten scheitern");
  for (const datei of dateien) {
    assert.ok(existsSync(datei), `${datei} ist geschrieben`);
    assert.ok(ablage.pfade.some((ziel) => !relative(ziel, datei).startsWith("..")), `${datei} liegt im Artefakt, abgelegt wird ${ablage.pfade.join(", ")}`);
  }
}

const AUSGAENGE = [
  ["grün", "last", GUTE_MESSUNG, GRUEN, 0],
  ["rot", "kurz", { ...GUTE_MESSUNG, verloreneAnrufe: 3 }, ROT, 1],
];

for (const [ausgang, art, messung, status, code] of AUSGAENGE) {
  test(`Lasttest: endet die Art ${art} ${ausgang}, liegt am Lauf das Artefakt lasttest-${art} mit Art, Commit und allem, was im Protokoll steht`, async (t) => {
    const lauf = await fahreEchtenLastlaufSchritt(t, art, { messung });
    assert.equal(lauf.status, code, lauf.ausgabe);
    pruefeArtefakt(lauf, status, { art, dateien: [lauf.ergebnisDatei] });
    const protokoll = JSON.parse(letzteZeile(lauf.stdout));
    const { abbruch, ...datei } = lies(lauf.ergebnisDatei);
    assert.deepEqual(datei, { art, commit: COMMIT, ...protokoll });
    assert.equal(abbruch, undefined, "ein Lauf mit Urteil ist kein Abbruch");
    assert.equal(datei.urteil.gruen, code === 0);
  });
}

test("Lasttest: bricht eine Art in der Vorabprüfung ab, steht der Grund aus dem Protokoll im Artefakt und kein Urteil", async (t) => {
  const lauf = await fahreEchtenLastlaufSchritt(t, "kurz", { netz: { TEST_ANRUFE: "echt" } });
  assert.equal(lauf.status, 1, lauf.ausgabe);
  pruefeArtefakt(lauf, ROT, { art: "kurz", dateien: [lauf.ergebnisDatei] });
  const { abbruch, ...rest } = lies(lauf.ergebnisDatei);
  assert.deepEqual(rest, { art: "kurz", commit: COMMIT });
  assert.match(abbruch, /anrufe_nicht_belegt_ohne_echte_telefonie/);
  assert.ok(lauf.stderr.includes(abbruch), `im Protokoll steht: ${lauf.stderr}`);
});

test("Lasttest: wird eine Art mitten in der Messung hart beendet, nennt das Artefakt einen Abbruch und nicht das Ergebnis eines früheren Versuchs", async (t) => {
  const lauf = await fahreEchtenLastlaufSchritt(t, "kurz", {
    k6: K6_BEENDET_DEN_LAUF,
    vorher: (datei) => {
      mkdirSync(dirname(datei), { recursive: true });
      writeFileSync(datei, JSON.stringify({ art: "kurz", commit: COMMIT, ergebnis: GUTE_MESSUNG, urteil: { gruen: true, gruende: [] } }));
    },
  });
  assert.notEqual(lauf.status, 0, lauf.ausgabe);
  pruefeArtefakt(lauf, ABGEBROCHEN, { art: "kurz", dateien: [lauf.ergebnisDatei] });
  const { abbruch, ...rest } = lies(lauf.ergebnisDatei);
  assert.deepEqual(rest, { art: "kurz", commit: COMMIT });
  assert.ok(abbruch, "der Abbruch ist benannt");
});

const mitLastdatenbank = (secrets) => ({ ...secrets, "Adresse der Lastdatenbank": secrets.STAGING_DATENBANK_URL.replace("/hermes?", "/hermes_last?") });

function ohneGeheimnis({ secrets }, datei) {
  const text = readFileSync(datei, "utf8");
  for (const [name, wert] of Object.entries(mitLastdatenbank(secrets))) assert.ok(!text.includes(wert), `der Wert von ${name} steht öffentlich lesbar in ${datei}`);
}

test("Lasttest: im Artefakt von stress liegt auch die Kapazitätskurve, und kein Zugang steht darin, auch wenn die Messung ihn nennt", async (t) => {
  const messung = (secrets) => ({ ...GUTE_MESSUNG, routen: [{ name: `route ${Object.values(mitLastdatenbank(secrets)).join(" ")}`, budgetMs: 1000, istMs: 2000 }] });
  const lauf = await fahreEchtenLastlaufSchritt(t, "stress", { messung });
  assert.equal(lauf.status, 1, lauf.ausgabe);
  assert.ok(lauf.kurveDatei, "der Schritt nennt mit KURVE_DATEI, wohin die Kurve kommt");
  pruefeArtefakt(lauf, ROT, { art: "stress", dateien: [lauf.ergebnisDatei, lauf.kurveDatei] });
  const [ersteStufe] = lies(lauf.kurveDatei);
  assert.equal(ersteStufe.anrufeJeMinute, 5);
  assert.match(ersteStufe.schwellen.join(), /route_ueber_budget/, "die Kurve nennt den Grund weiter");
  assert.equal(lies(lauf.ergebnisDatei).commit, COMMIT);
  ohneGeheimnis(lauf, lauf.ergebnisDatei);
  ohneGeheimnis(lauf, lauf.kurveDatei);
});

test("Lasttest: nennt ein unerwarteter Fehler die Zugänge, steht im Artefakt der Abbruch ohne sie", async (t) => {
  const lauf = await fahreEchtenLastlaufSchritt(t, "kurz", { k6: (secrets) => [`fehlt ${Object.values(mitLastdatenbank(secrets)).join(" ")}`] });
  assert.equal(lauf.status, 1, lauf.ausgabe);
  assert.ok(lauf.stderr.includes(lauf.secrets.RENDER_API_KEY), "der Fehlertext nennt die Zugänge wirklich");
  assert.match(lies(lauf.ergebnisDatei).abbruch, /ENOENT/);
  ohneGeheimnis(lauf, lauf.ergebnisDatei);
});

const NICHT_LESBAR = [
  ["antwortet Render nach der Datenbank nicht", { datenbank: "keine Antwort" }],
  ...[401, 404, 500].map((status) => [`antwortet Render nach der Datenbank mit ${status}`, { datenbank: { status, koerper: { message: `postgres ${DATENBANK_ID} failed` } } }]),
  ["nennt Render keinen Plan der Datenbank", { datenbank: { status: 200, koerper: { id: DATENBANK_ID, name: "hermes-staging-db" } } }],
  ["nennt Render weder Plan noch Instanzen des Servers", { dienst: { serviceDetails: { url: STAGING_ADRESSE } } }],
  ["antwortet Render nach der Vorabprüfung nicht mehr zum Server", { dienstNurEinmal: true }],
];

for (const [ausgang, art, messung, , code] of AUSGAENGE) {
  test(`Lasttest: kann der Job Plan oder Datenbank von Staging nicht lesen, endet die Art ${art} trotzdem ${ausgang}, mit derselben Messung und ohne Kennung oder Zugang in Artefakt und Protokoll`, async (t) => {
    const faelle = [["ist alles lesbar", {}], ...NICHT_LESBAR];
    const laeufe = await Promise.all(faelle.map(async ([fall, beiRender]) => ({ fall, lauf: await fahreEchtenLastlaufSchritt(t, art, { messung, beiRender }) })));
    const [{ lauf: lesbar }] = laeufe;
    const { ergebnis, urteil } = lies(lesbar.ergebnisDatei);
    for (const { fall, lauf } of laeufe) {
      assert.equal(lauf.status, code, `${fall}: ${lauf.ausgabe}`);
      const datei = lies(lauf.ergebnisDatei);
      assert.deepEqual({ urteil: datei.urteil, routen: datei.ergebnis.routen, verlorene: datei.ergebnis.verloreneAnrufe }, { urteil, routen: ergebnis.routen, verlorene: ergebnis.verloreneAnrufe }, fall);
      ohneGeheimnis(lauf, lauf.ergebnisDatei);
      for (const geheim of RENDER_GEHEIM) {
        assert.ok(!readFileSync(lauf.ergebnisDatei, "utf8").includes(geheim), `${fall}: ${geheim} steht im Artefakt`);
        assert.ok(!lauf.ausgabe.includes(geheim), `${fall}: ${geheim} steht im Protokoll`);
      }
      assert.ok(lauf.anfragen.includes(`GET https://api.render.com/v1/postgres/${DATENBANK_ID}`), `${fall}: der Job fragt Render nach der Datenbank von Staging, gefragt hat er: ${lauf.anfragen.join(", ")}`);
    }
  });
}
