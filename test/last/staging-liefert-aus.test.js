import assert from "node:assert/strict";
import { test } from "node:test";

import { ALTER_COMMIT, ERSATZ_SERVER, laufeMitAusliefern, MINUTE_MS, STAGING } from "./ausliefern-welt.js";
import { statistikErlaubt } from "./bestand-welt.js";
import { kenntDenWegNicht, WERTE_DER_LASTLAEUFE } from "./ersatz-attrappe.js";
import { ART_GRENZEN } from "./staging-soll.js";
import { ARTEN, gruende, K6_GESTARTET, maengel, VOM_LETZTEN_LAUF } from "./staging-welt.js";
import { COMMIT, ZUGAENGE } from "./staging-zugaenge.js";

const ALT = Object.freeze({ commit: ALTER_COMMIT });
const FRIST_MS = 20 * MINUTE_MS;
const KNAPP_IN_DER_FRIST_MS = 18 * MINUTE_MS;
const KURZER_AUSFALL_MS = MINUTE_MS;
const KOMMT_NIE = Infinity;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_VERBOTEN = 403;
const HTTP_SERVERFEHLER = 500;
const HTTP_NICHT_BEREIT = 503;
const KURZER_COMMIT = 7;
const TELEFONIE = "anrufe_nicht_belegt_ohne_echte_telefonie";

const auftraegeAn = ({ auftraege }) => auftraege.map(({ dienst, commit }) => ({ dienst, commit }));
const auftrag = (dienst) => ({ dienst, commit: COMMIT });

async function erreichtK6(t, fall) {
  const lauf = await laufeMitAusliefern(t, fall);
  assert.equal(lauf.meldung, K6_GESTARTET.message, "der Lauf erreicht k6");
  assert.deepEqual(lauf.beimStart.werte, WERTE_DER_LASTLAEUFE, "beim Start von k6 gelten am laufenden Ersatz-Server die Werte der Lastlaeufe");
  return lauf;
}

async function endetVorK6(t, fall) {
  const lauf = await laufeMitAusliefern(t, fall);
  assert.deepEqual(lauf.k6, [], "k6 startet nicht, es entsteht kein Kunde und kein Anruf");
  assert.ok(!lauf.datenbankSchritte.includes("gezählt"), "der Bestand wird nicht gezählt");
  assert.ok(!lauf.meldung.includes(ZUGAENGE.RENDER_API_KEY), "die Meldung nennt den Schluessel fuer Render nicht");
  maengel(lauf.meldung);
  return lauf;
}

const nenntCommit = (meldung, commit) => assert.ok(meldung.includes(commit.slice(0, KURZER_COMMIT)), `die Meldung nennt den Commit ${commit}, war: ${meldung}`);

for (const art of ARTEN) {
  test(`Lastlauf ${art}: laeuft auf Staging ein anderer Commit, liefert der Lauf seinen aus, und k6 startet erst, wenn keine alte Instanz mehr antwortet`, async (t) => {
    const lauf = await erreichtK6(t, { art, staging: { vorher: ALT } });
    assert.deepEqual(auftraegeAn(lauf), [auftrag(STAGING)]);
    assert.ok(lauf.beimStart.um >= lauf.stagingFertigUm, `die letzte alte Instanz endet nach ${lauf.stagingFertigUm} ms, k6 startete nach ${lauf.beimStart.um} ms`);
  });

  test(`Lastlauf ${art}: laeuft der Ersatz-Server mit einem anderen Commit, wird nur er ausgeliefert, und k6 startet erst, wenn er den Commit des Laufs nennt und neu eingestellt ist`, async (t) => {
    const lauf = await erreichtK6(t, { art, ersatz: { vorher: ALT } });
    assert.deepEqual(auftraegeAn(lauf), [auftrag(ERSATZ_SERVER)]);
    assert.ok(lauf.beimStart.um >= lauf.ersatzFertigUm);
  });

  test(`Lastlauf ${art}: laufen Staging und Ersatz-Server schon mit dem Commit des Laufs, wird nichts ausgeliefert`, async (t) => {
    const lauf = await erreichtK6(t, { art });
    assert.deepEqual(auftraegeAn(lauf), []);
    assert.equal(lauf.beimStart.um, 0, "der Lauf wartet auf nichts");
  });
}

test("Lastlauf grenzen: laeuft nur die zweite Instanz mit einem anderen Commit, liefert der Lauf seinen aus", async (t) => {
  const lauf = await erreichtK6(t, { art: ART_GRENZEN, staging: { vorher: { jeStelle: [{}, ALT] } } });
  assert.deepEqual(auftraegeAn(lauf), [auftrag(STAGING)]);
  assert.ok(lauf.beimStart.um >= lauf.stagingFertigUm);
});

for (const [name, vorher] of [
  ["nennt der Ersatz-Server keinen Commit", { commit: "" }],
  ["kennt der Ersatz-Server das Setzen der Werte noch nicht", { ...ALT, setzen: kenntDenWegNicht }],
]) {
  test(`Lastlauf: ${name}, wird er ausgeliefert, und k6 startet danach mit den Werten der Lastlaeufe`, async (t) => {
    assert.deepEqual(auftraegeAn(await erreichtK6(t, { ersatz: { vorher } })), [auftrag(ERSATZ_SERVER)]);
  });
}

test("Lastlauf: kennt der Ersatz-Server das Setzen der Werte auch nach dem Ausliefern nicht, endet der Lauf, statt ihn wieder auszuliefern", async (t) => {
  const lauf = await endetVorK6(t, { ersatz: { vorher: { ...ALT, setzen: kenntDenWegNicht }, nachher: { setzen: kenntDenWegNicht } } });
  assert.deepEqual(auftraegeAn(lauf), [auftrag(ERSATZ_SERVER)]);
});

test("Lastlauf: laufen beide mit einem anderen Commit, wird Staging erst beauftragt, wenn der Ersatz-Server den Commit nennt, denn Staging spricht ihn beim Start an", async (t) => {
  const lauf = await erreichtK6(t, { staging: { vorher: ALT }, ersatz: { vorher: ALT } });
  assert.deepEqual(auftraegeAn(lauf), [auftrag(ERSATZ_SERVER), auftrag(STAGING)]);
  assert.ok(lauf.auftraege[1].um >= lauf.ersatzFertigUm, "der Ersatz-Server laeuft schon mit dem Commit, wenn Staging beauftragt wird");
  assert.ok(lauf.beimStart.um >= lauf.stagingFertigUm);
});

for (const [dienst, fall] of [
  [STAGING, { staging: { vorher: ALT, bauMs: KNAPP_IN_DER_FRIST_MS } }],
  [ERSATZ_SERVER, { ersatz: { vorher: ALT, bauMs: KNAPP_IN_DER_FRIST_MS } }],
]) {
  test(`Lastlauf: braucht ${dienst} fuer das Ausliefern 18 Minuten, wartet der Lauf, und k6 startet`, async (t) => {
    const lauf = await erreichtK6(t, fall);
    assert.ok(lauf.beimStart.um >= KNAPP_IN_DER_FRIST_MS);
  });
}

const ohneVerbindung = () => {
  throw new TypeError("fetch failed");
};

for (const [name, fall] of [
  ["Staging", { staging: { vorher: ALT, nachher: { healthz: gestoertBisZurZweitenAntwort() } } }],
  ["der Ersatz-Server", { ersatz: { vorher: ALT, ausfallMs: KURZER_AUSFALL_MS } }],
]) {
  test(`Lastlauf: antwortet ${name} waehrend des Auslieferns kurz nicht, wartet der Lauf weiter, und k6 startet`, async (t) => {
    const lauf = await erreichtK6(t, fall);
    assert.equal(lauf.auftraege.length, 1);
  });
}

function gestoertBisZurZweitenAntwort() {
  let antworten = 0;
  return () => {
    antworten += 1;
    return antworten < 2 ? ohneVerbindung() : undefined;
  };
}

for (const [name, dienst, fall] of [
  ["Staging meldet weiter den alten Commit", STAGING, { staging: { vorher: ALT, bauMs: KOMMT_NIE } }],
  ["die zweite Instanz von Staging meldet weiter den alten Commit", STAGING, { art: ART_GRENZEN, staging: { vorher: ALT, nacheinanderMs: KOMMT_NIE } }],
  ["der Ersatz-Server meldet weiter den alten Commit", ERSATZ_SERVER, { ersatz: { vorher: ALT, bauMs: KOMMT_NIE } }],
  ["der Ersatz-Server meldet weiter den alten Commit, und auch Staging ist alt", ERSATZ_SERVER, { ersatz: { vorher: ALT, bauMs: KOMMT_NIE }, staging: { vorher: ALT } }],
]) {
  test(`Lastlauf: ${name}, endet der Lauf nach 20 Minuten ohne k6 und nennt den Dienst, den erwarteten und den gemeldeten Commit`, async (t) => {
    const lauf = await endetVorK6(t, fall);
    assert.deepEqual(auftraegeAn(lauf), [auftrag(dienst)], "nur dieser Dienst wurde beauftragt");
    const gewartet = lauf.endeUm - lauf.auftraege[0].um;
    assert.ok(gewartet >= FRIST_MS && gewartet <= FRIST_MS + MINUTE_MS, `gewartet hat der Lauf ${gewartet} ms`);
    assert.equal(maengel(lauf.meldung).length, 1);
    assert.match(lauf.meldung, new RegExp(`\\b${dienst}\\b`));
    nenntCommit(lauf.meldung, COMMIT);
    nenntCommit(lauf.meldung, ALTER_COMMIT);
  });
}

test("Lastlauf: meldet der Ersatz-Server bis zum Ende der Frist statt eines Commits einen Text, steht der Text nicht in der Meldung", async (t) => {
  const { meldung } = await endetVorK6(t, { ersatz: { vorher: { commit: "kaputt\n| fremder_grund: Text" }, bauMs: KOMMT_NIE } });
  assert.doesNotMatch(meldung, /kaputt|fremder_grund/);
  assert.match(meldung, /\bhermes-ersatz\b/);
  nenntCommit(meldung, COMMIT);
});

const ALTER_STAND = Object.freeze({ [STAGING]: { staging: { vorher: ALT } }, [ERSATZ_SERVER]: { ersatz: { vorher: ALT } } });

for (const [dienst, fall] of Object.entries(ALTER_STAND)) {
  for (const status of [HTTP_NICHT_ANGEMELDET, HTTP_VERBOTEN, HTTP_SERVERFEHLER]) {
    test(`Lastlauf: lehnt Render den Auftrag fuer ${dienst} mit ${status} ab, endet der Lauf sofort und nennt Dienst und HTTP-Status`, async (t) => {
      const ablehnung = () => Response.json({ message: "abgelehnt" }, { status });
      const { meldung, endeUm } = await endetVorK6(t, { ...fall, beiRender: { ablehnung } });
      assert.equal(endeUm, 0, "der Lauf wartet nicht auf einen Stand, der nicht kommt");
      assert.equal(maengel(meldung).length, 1);
      assert.match(meldung, new RegExp(`\\b${dienst}\\b`));
      assert.match(meldung, new RegExp(`(?<!\\d)${status}(?!\\d)`));
    });
  }
}

test("Lastlauf: kennt Render den Dienst hermes-ersatz nicht, endet der Lauf sofort, nennt den Dienst und beauftragt auch Staging nicht", async (t) => {
  const { meldung, endeUm, auftraege } = await endetVorK6(t, { ersatz: { vorher: ALT }, staging: { vorher: ALT }, beiRender: { unbekannt: [ERSATZ_SERVER] } });
  assert.equal(endeUm, 0);
  assert.deepEqual(auftraege, []);
  assert.match(meldung, /\bhermes-ersatz\b/);
});

const abgelehnt = () => new Response("{}", { status: HTTP_NICHT_ANGEMELDET });
const ohneErweiterung = async (text) => {
  if (/pg_stat_statements(?!_reset)/.test(text)) throw Object.assign(new Error("fehlt"), { code: "58P01" });
  return statistikErlaubt();
};
const datenbankWeg = Object.freeze({ datenbank: false, statusHttp: HTTP_NICHT_BEREIT });

for (const [name, fall, grund] of [
  ["sind die Servermesswerte nicht erreichbar", { staging: { vorher: ALT }, metrik: ohneVerbindung }, /^metrik_nicht_erreichbar$/],
  ["sind die Servermesswerte nicht erreichbar und nur der Ersatz-Server ist alt", { ersatz: { vorher: ALT }, metrik: ohneVerbindung }, /^metrik_nicht_erreichbar$/],
  ["fehlt pg_stat_statements", { staging: { vorher: ALT }, datenbank: { statistik: ohneErweiterung } }, /^abfragen_erweiterung_fehlt$/],
  ["telefoniert Staging echt", { staging: { vorher: { ...ALT, anrufe: "echt" } } }, /^anrufe_nicht_belegt_ohne_echte_telefonie$/],
  ["laufen zwei Instanzen statt einer", { staging: { vorher: ALT }, beiRender: { anzahl: () => 2 } }, /^instanzen_unerwartet$/],
  ["ist bei Staging Auto-Deploy an", { staging: { vorher: ALT }, beiRender: { dienst: { autoDeployTrigger: "commit" } } }, /^autodeploy_an$/],
  ["lehnt Staging den Status-Token ab", { staging: { vorher: { ...ALT, statusHttp: HTTP_NICHT_ANGEMELDET, anrufe: null } }, ersatz: { vorher: ALT } }, /^status_token_abgelehnt$/],
  ["lehnt der Ersatz-Server den Zugang ab", { staging: { vorher: ALT }, ersatz: { vorher: { ...ALT, setzen: abgelehnt } } }, /^ersatz_zugang_abgelehnt$/],
  ["erreicht Staging seine Datenbank nicht", { staging: { vorher: { ...ALT, ...datenbankWeg } } }, /datenbank/],
  ["ist nur der Ersatz-Server alt und bei Staging ein Grenzwert falsch", { ersatz: { vorher: ALT }, staging: { vorher: { werte: { MAX_CALLS_PER_HOUR: 6 } } } }, /^grenzwerte_unerwartet$/],
]) {
  test(`Lastlauf mit altem Stand: ${name}, wird nichts ausgeliefert, weil das den Mangel nicht behebt`, async (t) => {
    const lauf = await endetVorK6(t, fall);
    assert.deepEqual(lauf.auftraege, []);
    assert.equal(lauf.endeUm, 0, "der Lauf endet sofort");
    assert.ok(gruende(lauf.meldung).some((genannt) => grund.test(genannt)), lauf.meldung);
    assert.deepEqual(lauf.werteAmEnde, VOM_LETZTEN_LAUF, "am Ersatz-Server ist nichts verstellt");
  });
}

for (const [name, fall, grund] of [
  ["meldet Staging echte Telefonie", { staging: { vorher: ALT, nachher: { anrufe: "echt" } } }, TELEFONIE],
  ["meldet nur die zweite neue Instanz echte Telefonie", { art: ART_GRENZEN, staging: { vorher: ALT, nachher: { jeStelle: [{}, { anrufe: "echt" }] } } }, TELEFONIE],
  ["leitet Staging den Login nicht mehr an den Ersatz-Server", { staging: { vorher: ALT, nachher: { loginZiel: "https://api.workos.com" } } }, "ersatz_nicht_angebunden"],
  ["weicht ein Grenzwert der neuen Instanz vom Soll ab", { staging: { vorher: ALT, nachher: { werte: { MAX_CALLS_PER_HOUR: 6 } } } }, "grenzwerte_unerwartet"],
]) {
  test(`SG-30 Lastlauf: ${name}, nachdem der Lauf ausgeliefert hat, startet k6 nicht, und am Ersatz-Server ist nichts verstellt`, async (t) => {
    const lauf = await endetVorK6(t, fall);
    assert.deepEqual(auftraegeAn(lauf), [auftrag(STAGING)], "ausgeliefert wird genau einmal");
    assert.deepEqual(gruende(lauf.meldung), [grund]);
    assert.deepEqual(lauf.werteAmEnde, VOM_LETZTEN_LAUF);
  });
}

test("Lastlauf: war ein Grenzwert nur in der alten Instanz falsch und stimmt nach dem Ausliefern, startet k6", async (t) => {
  const lauf = await erreichtK6(t, { staging: { vorher: { ...ALT, werte: { MAX_CALLS_PER_HOUR: 6 } } } });
  assert.deepEqual(auftraegeAn(lauf), [auftrag(STAGING)]);
});

for (const art of ["kurz", ART_GRENZEN]) {
  test(`Lastlauf ${art}: nennt ein alter Stand von Staging auf der Statusroute seine Instanz nicht, liefert der Lauf trotzdem aus`, async (t) => {
    const lauf = await erreichtK6(t, { art, staging: { vorher: { ...ALT, ohneInstanz: true } } });
    assert.deepEqual(auftraegeAn(lauf), [auftrag(STAGING)]);
  });
}
