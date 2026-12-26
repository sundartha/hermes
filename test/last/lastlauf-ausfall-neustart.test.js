import assert from "node:assert/strict";
import { test } from "node:test";

import { meldeLauf } from "../../scripts/last/staging.mjs";
import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { kenntDenWegNicht } from "./ersatz-attrappe.js";
import {
  ALTE_INSTANZ,
  baueWelt,
  COMMIT,
  FREMDE_INSTANZ,
  FREMDER_COMMIT,
  GESPRAECH_MS,
  json,
  keineVerbindung,
  NEUE_INSTANZ,
  RENDER_STANDARD,
  SEKUNDE_MS,
  START_MS,
  UMGEBUNG,
  ZWEITE_NEUE_INSTANZ,
} from "./render-neustart-welt.js";

const MINUTE_MS = 60_000;
const NEUSTART_AB_MS = 5 * MINUTE_MS;
const NEUSTART_SPIELRAUM_MS = 5000;
const K6_LAUF_MS = 2_300_000;
const HTTP_EINGEREIHT = 202;
const HTTP_VERBOTEN = 403;
const HTTP_SERVERFEHLER = 500;
const HTTP_GATEWAY = 502;
const HTTP_NICHT_BEREIT = 503;
const ANRUFE = 140;
const BETROFFEN = 14;
const UEBERSTANDEN = 6;
const VOR_DEM_UMSCHALTEN_ZU_ENDE = 12;
const UEBERSTANDEN_AB = 17;
const UEBERSTANDEN_BIS = 22;
const UEBERSTANDEN_AUSGEHEND = 18;
const UEBERSTANDEN_EINGEHEND = 20;
const NACH_DEM_UMSCHALTEN_BEGONNEN = 24;
const ERSTER_DANACH = 27;
const ZWEITER_DANACH = 28;
const BETROFFENE_EINGEHENDE = [15, 20, 25];
const DEPLOY = { methode: "POST", pfad: `/services/${STAGING_DIENST}/deploys`, koerper: { commitId: COMMIT } };
const NEUSTART = { methode: "POST", pfad: `/services/${STAGING_DIENST}/restart`, koerper: undefined };

const aendere = (kennung, felder) => (anrufe) => anrufe.map((anruf) => (anruf.kennung === kennung ? { ...anruf, ...felder } : anruf));
const ohne = (weg) => (anrufe) => anrufe.filter((anruf) => !weg(anruf));
const HAENGT = { ende: null, status: null, result_state: null, result_reason: null, objective_achieved: null, zusammenfassung: false };
const ABGEBROCHEN = { status: "failed" };
const ANDERES_ERGEBNIS = { result_state: "not_done", result_reason: "declined", objective_achieved: false };
const ERGEBNIS_WIE_AUSGEHEND = { result_state: "done_confirmed", result_reason: null, objective_achieved: true };

const aenderungen = (welt) => welt.geaendert().map(({ methode, pfad, koerper }) => ({ methode, pfad, koerper }));

function neustartUndDeployGeprueft(welt) {
  assert.deepEqual(aenderungen(welt), [NEUSTART, DEPLOY], "der Lauf startet Staging genau einmal neu, deployt danach genau einmal den geprueften Commit und aendert bei Render sonst nichts");
}

function keinDeployGeprueft(welt) {
  assert.deepEqual(aenderungen(welt), [NEUSTART], "ohne abgeschlossenen Neustart loest der Lauf keinen Deploy aus");
}

async function laufeMitNeustart(t, faelle) {
  const welt = baueWelt(t, faelle);
  const lauf = await welt.laufe();
  neustartUndDeployGeprueft(welt);
  return { ...lauf, welt };
}

function zusammenfassung(lauf, frage = "Q9") {
  const angehaengt = [];
  const code = meldeLauf(lauf, { GITHUB_STEP_SUMMARY: "zusammenfassung.md" }, { schreibe: () => {}, haengeAn: (datei, text) => angehaengt.push(text), ausgabe: () => {} });
  return { code, zeilen: angehaengt.join("").split("\n").filter((zeile) => new RegExp(`\\b${frage}\\b`).test(zeile)) };
}

test("Lastlauf ausfall: in Minute 5 startet Staging unter Last einmal neu, alle Anrufe enden richtig, q9 nennt Zahl und Ausgang und die Probe ist gruen", async (t) => {
  const { ergebnis, urteil, welt } = await laufeMitNeustart(t);
  const [{ um }] = welt.geaendert();
  const seitStart = um - START_MS;
  assert.ok(seitStart >= NEUSTART_AB_MS && seitStart <= NEUSTART_AB_MS + NEUSTART_SPIELRAUM_MS, `der Neustart kommt 5 Minuten nach dem Start der Last, war nach ${seitStart} ms`);
  assert.equal(welt.stand.k6EndeMs, K6_LAUF_MS, "die Last laeuft waehrend des Neustarts weiter bis zum Ende");
  assert.deepEqual(ergebnis.q9, { betroffen: BETROFFEN, ueberstanden: UEBERSTANDEN, ausgang: { richtig: BETROFFEN, falsch: 0, haengt: 0 }, probe: "gruen" });
  assert.deepEqual(urteil, { gruen: true, gruende: [] });
  assert.equal(ergebnis.anrufe.length, ANRUFE);
  assert.ok(!JSON.stringify(ergebnis).includes(UMGEBUNG.RENDER_API_KEY), "der Render-Schluessel steht nicht im Ergebnis");
});

const ROTE_ANRUFE = [
  ["ein Anruf, der den Neustart erlebte, abbricht", aendere(UEBERSTANDEN_AUSGEHEND, ABGEBROCHEN), ["anruf_ergebnis_falsch"], { ueberstanden: 5, ausgang: { richtig: 13, falsch: 1, haengt: 0 } }],
  ["ein Anruf, der den Neustart erlebte, nie endet", aendere(UEBERSTANDEN_AUSGEHEND, HAENGT), ["anruf_haengt"], { ueberstanden: 5, ausgang: { richtig: 13, falsch: 0, haengt: 1 } }],
  ["ein lange vor dem Neustart begonnener Anruf nie endet", aendere(5, HAENGT), ["anruf_haengt"], { betroffen: 15, ueberstanden: 6, ausgang: { richtig: 14, falsch: 0, haengt: 1 } }],
  ["ein ausgehender Anruf nach dem Neustart ein anderes Ergebnis hat als ungestoerte", aendere(UEBERSTANDEN_AUSGEHEND, ANDERES_ERGEBNIS), ["anruf_weicht_ab"], { ueberstanden: 5, ausgang: { richtig: 13, falsch: 1, haengt: 0 } }],
  ["ein eingehender Anruf das uebliche Ergebnis ausgehender Anrufe hat", aendere(UEBERSTANDEN_EINGEHEND, ERGEBNIS_WIE_AUSGEHEND), ["anruf_weicht_ab"], { ueberstanden: 5, ausgang: { richtig: 13, falsch: 1, haengt: 0 } }],
  ["ein Anruf abweicht, der zwischen Umschalten und Ende der alten Instanz begann", aendere(NACH_DEM_UMSCHALTEN_BEGONNEN, ANDERES_ERGEBNIS), ["anruf_weicht_ab"], { ausgang: { richtig: 13, falsch: 1, haengt: 0 } }],
  ["kein Anruf das Abschalten der alten Instanz erlebte", ohne(({ kennung }) => kennung >= UEBERSTANDEN_AB && kennung <= UEBERSTANDEN_BIS), ["kein_anruf_beim_abschalten"], { betroffen: 8, ueberstanden: 0, ausgang: { richtig: 8, falsch: 0, haengt: 0 } }],
  ["fuer eingehende Anrufe kein ungestoerter zum Vergleich da ist", ohne(({ kennung, richtung }) => richtung === "eingehend" && !BETROFFENE_EINGEHENDE.includes(kennung)), ["vergleich_fehlt"], {}],
  ["nach dem Neustart kein ausgehender Anruf mehr beginnt", ohne(({ kennung, richtung }) => richtung === "ausgehend" && kennung >= ERSTER_DANACH), ["probe_rot"], { probe: "rot" }],
  ["der erste ausgehende Anruf nach dem Neustart scheitert, auch wenn spaetere gelingen", aendere(ERSTER_DANACH, ABGEBROCHEN), ["anruf_ergebnis_falsch", "probe_rot"], { probe: "rot", ausgang: { richtig: 14, falsch: 0, haengt: 0 } }],
  ["der erste ausgehende Anruf nach dem Neustart haengt", aendere(ERSTER_DANACH, HAENGT), ["anruf_haengt", "probe_rot"], { probe: "rot" }],
];

for (const [name, anrufe, gruende, q9] of ROTE_ANRUFE) {
  test(`Lastlauf ausfall: der Lauf ist rot mit ${gruende.join(" und ")}, wenn ${name}`, async (t) => {
    const { ergebnis, urteil } = await laufeMitNeustart(t, { anrufe });
    assert.deepEqual(urteil.gruende.toSorted(), gruende);
    assert.equal(urteil.gruen, false);
    assert.partialDeepStrictEqual(ergebnis.q9, q9);
  });
}

const GRUENE_ANRUFE = [
  ["vor dem Umschalten zu Ende war", VOR_DEM_UMSCHALTEN_ZU_ENDE],
  ["erst nach dem Ende der alten Instanz als zweiter begann", ZWEITER_DANACH],
];

for (const [name, kennung] of GRUENE_ANRUFE) {
  test(`Lastlauf ausfall: ein einzelner Anruf mit anderem Ergebnis, der ${name}, zaehlt nicht zum Neustart`, async (t) => {
    const { ergebnis, urteil } = await laufeMitNeustart(t, { anrufe: aendere(kennung, ANDERES_ERGEBNIS) });
    assert.deepEqual(urteil, { gruen: true, gruende: [] });
    assert.equal(ergebnis.q9.betroffen, BETROFFEN);
  });
}

function nurEinAnrufEndetNachSigterm(abstandMs) {
  return (anrufe, { sigterm }) =>
    anrufe
      .filter(({ kennung }) => kennung < UEBERSTANDEN_AB || kennung > UEBERSTANDEN_BIS || kennung === UEBERSTANDEN_AUSGEHEND)
      .map((anruf) => (anruf.kennung === UEBERSTANDEN_AUSGEHEND ? { ...anruf, beginn: sigterm + abstandMs - GESPRAECH_MS, ende: sigterm + abstandMs } : anruf));
}

for (const [abstandMs, ueberstanden, gruende] of [
  [SEKUNDE_MS - 1, 0, ["kein_anruf_beim_abschalten"]],
  [SEKUNDE_MS, 1, []],
]) {
  test(`Lastlauf ausfall: endet der einzige Anruf ${abstandMs} ms nach dem SIGTERM, haben ${ueberstanden} den Neustart ueberstanden, weil die Dauer auf Sekunden gerundet ist`, async (t) => {
    const { ergebnis, urteil } = await laufeMitNeustart(t, { anrufe: nurEinAnrufEndetNachSigterm(abstandMs) });
    assert.equal(ergebnis.q9?.ueberstanden, ueberstanden);
    assert.deepEqual(urteil.gruende, gruende);
  });
}

const VIELE_ZEILEN = 130;
const rauschen = (abMs) => Array.from({ length: VIELE_ZEILEN }, (_, stelle) => ({ um: abMs + stelle, instanz: ALTE_INSTANZ, text: "GET /app/hilfe?suche=shutdown 200" }));
const LOG_KURZ_VOR_GRENZE_MS = 200_000;
const LOG_NACH_GRENZE_MS = 300_000;
const UMSCHALTEN_SPAET_MS = 8 * MINUTE_MS;
const UMSCHALTEN_NACH_GRENZE_MS = 11 * MINUTE_MS;
const NIE_MS = 100 * MINUTE_MS;
const ALT_ANTWORTET_NOCHMAL_AB_MS = 54_000;
const ALT_ANTWORTET_NOCHMAL_BIS_MS = 59_000;

const TROTZDEM_GRUEN = [
  ["Render die Logzeilen ueber mehrere Seiten verteilt", { logs: (zeilen, { sigterm, flush }) => (sigterm === undefined ? zeilen : [...zeilen, ...rauschen(sigterm - SEKUNDE_MS), ...rauschen(flush + 1)]) }],
  ["die SIGTERM-Zeile erst nach der Abschlusszeile ankommt", { logs: (zeilen) => zeilen.map((zeile) => (zeile.text.includes("Signal SIGTERM") ? { ...zeile, verzugMs: MINUTE_MS } : zeile)) }],
  ["die Logzeilen erst Minuten spaeter ankommen", { logVerzugMs: LOG_KURZ_VOR_GRENZE_MS }],
  ["der erste Logabruf mit 502 scheitert", { logStoerung: (nummer) => (nummer === 1 ? json({}, HTTP_GATEWAY) : undefined) }],
  ["der erste Logabruf keine Verbindung bekommt", { logStoerung: (nummer) => (nummer === 1 ? keineVerbindung() : undefined) }],
  ["das Umschalten erst nach 8 Minuten kommt", { umschaltenNachMs: UMSCHALTEN_SPAET_MS }],
  ["healthz beim Umschalten kurz mit 503 antwortet", { healthz: ({ seitNeustartMs }) => (seitNeustartMs >= 40_000 && seitNeustartMs < 52_000 ? json({ ok: false, commit: UMGEBUNG.GITHUB_SHA }, HTTP_NICHT_BEREIT) : undefined) }],
  ["healthz beim Umschalten kurz nicht erreichbar ist", { healthz: ({ seitNeustartMs }) => (seitNeustartMs >= 40_000 && seitNeustartMs < 52_000 ? keineVerbindung() : undefined) }],
];

for (const [name, faelle] of TROTZDEM_GRUEN) {
  test(`Lastlauf ausfall: der Neustart ist belegt und der Lauf gruen, auch wenn ${name}`, async (t) => {
    const { ergebnis, urteil } = await laufeMitNeustart(t, faelle);
    assert.deepEqual(urteil, { gruen: true, gruende: [] });
    assert.ok(ergebnis.q9?.ueberstanden >= 1);
  });
}

test("Lastlauf ausfall: antwortet nach der neuen noch einmal die alte Instanz, zaehlt erst ihre letzte Antwort als Umschalten", async (t) => {
  const healthz = ({ normal, seitNeustartMs }) => (seitNeustartMs >= ALT_ANTWORTET_NOCHMAL_AB_MS && seitNeustartMs < ALT_ANTWORTET_NOCHMAL_BIS_MS ? { ...normal, instanz: ALTE_INSTANZ } : undefined);
  const { ergebnis, urteil } = await laufeMitNeustart(t, { healthz });
  assert.deepEqual(urteil, { gruen: true, gruende: [] });
  assert.deepEqual([ergebnis.q9.betroffen, ergebnis.q9.ueberstanden], [BETROFFEN - 1, UEBERSTANDEN + 1]);
});

const nurZeilen = (behalten) => ({ logs: (zeilen) => zeilen.filter(behalten) });
const FEHLGESCHLAGENE_NEUSTARTS = [
  ["Render den Neustart mit 403 ablehnt", "neustart_abgelehnt", { neustartAntwort: () => json({ message: "forbidden" }, HTTP_VERBOTEN) }],
  ["Render den Neustart mit 500 beantwortet", "neustart_abgelehnt", { neustartAntwort: () => json({}, HTTP_SERVERFEHLER) }],
  ["Render beim Neustart nicht erreichbar ist", "neustart_abgelehnt", { neustartAntwort: keineVerbindung }],
  ["nie eine neue Instanz antwortet", "umschalten_fehlt", { umschaltenNachMs: NIE_MS }],
  ["die neue Instanz erst nach 11 Minuten antwortet", "umschalten_fehlt", { umschaltenNachMs: UMSCHALTEN_NACH_GRENZE_MS }],
  ["die SIGTERM-Zeile der alten Instanz fehlt", "abschaltsignal_fehlt", nurZeilen(({ instanz, text }) => instanz !== ALTE_INSTANZ || !text.includes("Signal SIGTERM"))],
  ["die Abschlusszeile der alten Instanz fehlt", "abschluss_fehlt", nurZeilen(({ instanz, text }) => instanz !== ALTE_INSTANZ || !text.startsWith("[shutdown] Alle Schreibvorgänge"))],
  ["die Logzeilen nur unter einer anderen Instanz stehen", "abschaltsignal_fehlt", { logs: (zeilen) => zeilen.map((zeile) => ({ ...zeile, instanz: FREMDE_INSTANZ })) }],
  ["die Logzeilen erst nach der Grenze von 5 Minuten ankommen", "abschaltsignal_fehlt", { logVerzugMs: LOG_NACH_GRENZE_MS }],
  ["Render die Logs nie liefert", "abschaltsignal_fehlt", { logStoerung: () => json({}, HTTP_SERVERFEHLER) }],
];

for (const [name, grund, faelle] of FEHLGESCHLAGENE_NEUSTARTS) {
  test(`Lastlauf ausfall: die Last laeuft zu Ende und der Lauf ist rot mit ${grund}, wenn ${name}`, async (t) => {
    const welt = baueWelt(t, faelle);
    const { ergebnis, urteil } = await welt.laufe();
    keinDeployGeprueft(welt);
    assert.equal(welt.stand.k6EndeMs, K6_LAUF_MS);
    assert.ok(urteil.gruende.includes(grund), `der Grund ${grund} fehlt, waren ${urteil.gruende.join(", ")}`);
    assert.equal(urteil.gruen, false);
    assert.equal(ergebnis.anrufe.length, ANRUFE, "das Ergebnis der Anrufe bleibt sichtbar");
  });
}

test("Lastlauf ausfall: laeuft die neue Instanz mit einem anderen Commit, ist der Lauf rot mit stand_gewechselt", async (t) => {
  const { urteil } = await baueWelt(t, { healthz: ({ normal, neu }) => (neu ? { ...normal, commit: FREMDER_COMMIT } : undefined) }).laufe();
  assert.ok(urteil.gruende.includes("stand_gewechselt"), `waren ${urteil.gruende.join(", ")}`);
  assert.equal(urteil.gruen, false);
});

const KURZ_SICHTBAR_MS = 6000;
for (const [name, abMs] of [
  ["2 Minuten nach dem Start, vor dem Neustart", 2 * MINUTE_MS],
  ["in Minute 10, zwischen Neustart und Deploy", 10 * MINUTE_MS],
  ["in Minute 20, nach dem Deploy", 20 * MINUTE_MS],
  ["in Minute 36, waehrend die letzten Kunden auslaufen", 36 * MINUTE_MS],
]) {
  test(`Lastlauf ausfall: antwortet ${name}, 6 s lang eine unbekannte Instanz, ist der Lauf rot mit instanz_unerwartet`, async (t) => {
    const healthz = ({ normal, seitStartMs }) => (seitStartMs >= abMs && seitStartMs < abMs + KURZ_SICHTBAR_MS ? { ...normal, instanz: FREMDE_INSTANZ } : undefined);
    const welt = baueWelt(t, { healthz });
    const { urteil } = await welt.laufe();
    assert.ok(urteil.gruende.includes("instanz_unerwartet"), `waren ${urteil.gruende.join(", ")}`);
    assert.equal(urteil.gruen, false);
  });
}

test("Lastlauf ausfall: bricht k6 vor Minute 5 ab, endet der Lauf mit dessen Fehler und startet Staging nicht mehr neu", async (t) => {
  const welt = baueWelt(t, { k6FehlerNachMs: 2 * MINUTE_MS });
  await assert.rejects(welt.laufe(), /k6 endete mit 107/);
  assert.deepEqual(welt.geaendert(), []);
});

const ohneSchluessel = (wert) => ({ umgebung: { ...UMGEBUNG, RENDER_API_KEY: wert } });
const ABBRUECHE = [
  ["RENDER_API_KEY fehlt", {}, ohneSchluessel(undefined), /Staging-Lastlauf abgebrochen: .*RENDER_API_KEY/],
  ["RENDER_API_KEY leer ist", {}, ohneSchluessel("  "), /Staging-Lastlauf abgebrochen: .*RENDER_API_KEY/],
  ["der Dienst bei Render die Adresse der Produktion hat", { dienst: { serviceDetails: { url: "https://vodafone-agent.onrender.com" } } }, {}, /Staging-Lastlauf abgebrochen: render_dienst_unerwartet/],
  ["der Dienst bei Render keine Adresse nennt", { dienst: { serviceDetails: undefined } }, {}, /Staging-Lastlauf abgebrochen: render_dienst_unerwartet/],
  ["Render den Dienst nicht kennt", { dienstFehlt: true }, {}, /Staging-Lastlauf abgebrochen: render_dienst_unerwartet/],
  ["Auto-Deploy auf commit steht", { dienst: { autoDeploy: "yes", autoDeployTrigger: "commit" } }, {}, /Staging-Lastlauf abgebrochen: autodeploy_an/],
  ["Auto-Deploy auf checksPass steht", { dienst: { autoDeploy: "yes", autoDeployTrigger: "checksPass" } }, {}, /Staging-Lastlauf abgebrochen: autodeploy_an/],
  ["der Ersatz das Setzen der Werte nicht kennt", { ersatz: { setzen: kenntDenWegNicht } }, {}, /Staging-Lastlauf abgebrochen: ersatz_veraltet: /],
  ["Render den Auto-Deploy nicht nennt", { dienst: { autoDeployTrigger: undefined } }, {}, /Staging-Lastlauf abgebrochen: autodeploy_an/],
];

for (const [name, faelle, optionen, grund] of ABBRUECHE) {
  test(`SG-30 Lastlauf ausfall: bricht vor k6 ohne Neustart ab, wenn ${name}`, async (t) => {
    const welt = baueWelt(t, faelle);
    await assert.rejects(welt.laufe(optionen), grund);
    assert.deepEqual([welt.stand.k6, welt.geaendert()], [[], []]);
  });
}

test("SG-30 Lastlauf ausfall: der Render-Schluessel geht nie an eine fremde Adresse aus RENDER_API_URL", async (t) => {
  const fremd = "https://render.example.invalid";
  const welt = baueWelt(t, { renderUrl: fremd });
  await assert.rejects(welt.laufe({ umgebung: { ...UMGEBUNG, RENDER_API_URL: fremd } }), /Staging-Lastlauf abgebrochen: RENDER_API_URL_/);
  assert.deepEqual([welt.stand.render, welt.stand.k6], [[], []]);
});

test("Lastlauf ausfall: ohne RENDER_API_URL geht der Neustart an die echte Render-API", async (t) => {
  const welt = baueWelt(t, { renderUrl: RENDER_STANDARD });
  const { urteil } = await welt.laufe({ umgebung: { ...UMGEBUNG, RENDER_API_URL: undefined } });
  neustartUndDeployGeprueft(welt);
  assert.deepEqual(urteil, { gruen: true, gruende: [] });
});

for (const art of ["kurz", "last", "spitze", "dauer"]) {
  test(`Lastlauf ${art}: liest bei Render nur Messwerte, aendert dort nichts und braucht kein abgeschaltetes Auto-Deploy`, async (t) => {
    const welt = baueWelt(t, { dienst: { autoDeployTrigger: "commit" } });
    const { ergebnis, urteil } = await welt.laufe({ umgebung: { ...UMGEBUNG, ART: art } });
    assert.notEqual(welt.stand.render.length, 0, "der Lauf liest CPU und Arbeitsspeicher bei Render");
    for (const { methode, pfad } of welt.stand.render) assert.match(`${methode} ${pfad}`, /^GET \/metrics\//);
    assert.deepEqual(urteil, { gruen: true, gruende: [] });
    assert.deepEqual([Object.hasOwn(ergebnis, "q9"), Object.hasOwn(ergebnis, "q10")], [false, false]);
  });
}

test("Lastlauf ausfall: die Zusammenfassung des Laufs nennt in einer Zeile fuer Q9 die ueberstandenen Anrufe und gruen", async (t) => {
  const { code, zeilen } = zusammenfassung(await baueWelt(t).laufe());
  assert.equal(code, 0);
  assert.equal(zeilen.length, 1, "genau eine Zeile fuer Q9");
  assert.match(zeilen[0], new RegExp(`\\b${UEBERSTANDEN}\\b`));
  assert.match(zeilen[0], /gr(?:ü|ue)n/i);
  assert.doesNotMatch(zeilen[0], /\brot\b/i);
});

for (const [name, faelle] of [
  ["die Probe rot ist", { anrufe: aendere(ERSTER_DANACH, ABGEBROCHEN) }],
  ["Render den Neustart ablehnt", { neustartAntwort: () => json({}, HTTP_SERVERFEHLER) }],
]) {
  test(`Lastlauf ausfall: die Zusammenfassung nennt Q9 rot, wenn ${name}`, async (t) => {
    const { code, zeilen } = zusammenfassung(await baueWelt(t, faelle).laufe());
    assert.equal(code, 1);
    assert.equal(zeilen.length, 1, "genau eine Zeile fuer Q9");
    assert.match(zeilen[0], /\brot\b/i);
  });
}

const DEPLOY_AB_MS = 15 * MINUTE_MS;
const ABSCHALT_MS = 2000;
const GRENZE_MS = 8000;
const DEPLOY_BETROFFEN = 15;
const DEPLOY_UEBERSTANDEN = 5;
const DEPLOY_UEBERSTANDEN_AB = 67;
const DEPLOY_UEBERSTANDEN_BIS = 71;
const DEPLOY_UEBERSTANDEN_AUSGEHEND = 68;
const NACH_DEM_DEPLOY_UMSCHALTEN_BEGONNEN = 74;
const BEIM_DEPLOY_BETROFFENE_EINGEHENDE = [70, 75];
const Q9_GUT = { betroffen: BETROFFEN, ueberstanden: UEBERSTANDEN, ausgang: { richtig: BETROFFEN, falsch: 0, haengt: 0 }, probe: "gruen" };

test("Lastlauf ausfall: in Minute 15 deployt der Lauf unter Last einmal den geprueften Commit, q10 nennt die Abschaltzeit der alten Instanz und Zahl und Ausgang der Anrufe", async (t) => {
  const { ergebnis, urteil, welt } = await laufeMitNeustart(t);
  const seitStart = welt.geaendert()[1].um - START_MS;
  assert.ok(seitStart >= DEPLOY_AB_MS && seitStart <= DEPLOY_AB_MS + NEUSTART_SPIELRAUM_MS, `der Deploy kommt 15 Minuten nach dem Start der Last, war nach ${seitStart} ms`);
  assert.deepEqual(ergebnis.q10, { abschaltMs: ABSCHALT_MS, betroffen: DEPLOY_BETROFFEN, ueberstanden: DEPLOY_UEBERSTANDEN, ausgang: { richtig: DEPLOY_BETROFFEN, falsch: 0, haengt: 0 } });
  assert.deepEqual(ergebnis.q9, Q9_GUT);
  assert.deepEqual(urteil, { gruen: true, gruende: [] });
});

for (const [deployFlushMs, gruende] of [
  [GRENZE_MS - 1, []],
  [GRENZE_MS, ["deploy_abschaltfrist_verfehlt"]],
]) {
  test(`Lastlauf ausfall: braucht die alte Instanz beim Deploy ${deployFlushMs} ms vom SIGTERM bis zum Ende, ist der Lauf ${gruende.length === 0 ? "gruen" : "rot"}`, async (t) => {
    const { ergebnis, urteil } = await laufeMitNeustart(t, { deployFlushMs });
    assert.equal(ergebnis.q10?.abschaltMs, deployFlushMs);
    assert.deepEqual(urteil, { gruen: gruende.length === 0, gruende });
  });
}

const ROTE_ANRUFE_BEIM_DEPLOY = [
  ["ein Anruf, der den Deploy erlebte, abbricht", aendere(DEPLOY_UEBERSTANDEN_AUSGEHEND, ABGEBROCHEN), ["anruf_ergebnis_falsch"], { ueberstanden: 4, ausgang: { richtig: 14, falsch: 1, haengt: 0 } }],
  ["ein Anruf, der den Deploy erlebte, nie endet", aendere(DEPLOY_UEBERSTANDEN_AUSGEHEND, HAENGT), ["anruf_haengt"], { ueberstanden: 4, ausgang: { richtig: 14, falsch: 0, haengt: 1 } }],
  ["ein Anruf nach dem Deploy ein anderes Ergebnis hat als ungestoerte", aendere(DEPLOY_UEBERSTANDEN_AUSGEHEND, ANDERES_ERGEBNIS), ["deploy_anruf_weicht_ab"], { ueberstanden: 4, ausgang: { richtig: 14, falsch: 1, haengt: 0 } }],
  ["ein Anruf abweicht, der zwischen Umschalten und Ende der alten Instanz begann", aendere(NACH_DEM_DEPLOY_UMSCHALTEN_BEGONNEN, ANDERES_ERGEBNIS), ["deploy_anruf_weicht_ab"], { ueberstanden: 5, ausgang: { richtig: 14, falsch: 1, haengt: 0 } }],
  ["kein Anruf das Abschalten der alten Instanz erlebte", ohne(({ kennung }) => kennung >= DEPLOY_UEBERSTANDEN_AB && kennung <= DEPLOY_UEBERSTANDEN_BIS), ["deploy_kein_anruf_beim_abschalten"], { betroffen: 10, ueberstanden: 0, ausgang: { richtig: 10, falsch: 0, haengt: 0 } }],
];

for (const [name, anrufe, gruende, q10] of ROTE_ANRUFE_BEIM_DEPLOY) {
  test(`Lastlauf ausfall: beim Deploy ist der Lauf rot mit ${gruende.join(" und ")}, wenn ${name}, und q9 bleibt davon unberuehrt`, async (t) => {
    const { ergebnis, urteil } = await laufeMitNeustart(t, { anrufe });
    assert.deepEqual(urteil, { gruen: false, gruende });
    assert.partialDeepStrictEqual(ergebnis.q10, q10);
    assert.deepEqual(ergebnis.q9, Q9_GUT);
  });
}

test("Lastlauf ausfall: Anrufe, die der Neustart traf, gelten beim Deploy nicht als ungestoerter Vergleich, und umgekehrt", async (t) => {
  const nurBetroffeneEingehende = ohne(({ kennung, richtung }) => richtung === "eingehend" && ![...BETROFFENE_EINGEHENDE, ...BEIM_DEPLOY_BETROFFENE_EINGEHENDE].includes(kennung));
  const { urteil } = await laufeMitNeustart(t, { anrufe: nurBetroffeneEingehende });
  assert.deepEqual(urteil.gruende.toSorted(), ["deploy_vergleich_fehlt", "vergleich_fehlt"]);
});

for (const [ersteMs, zweiteMs, gruende] of [
  [3000, 6500, []],
  [6500, 3000, []],
  [ABSCHALT_MS, GRENZE_MS, ["deploy_abschaltfrist_verfehlt"]],
]) {
  test(`Lastlauf ausfall: enden beim Deploy zwei alte Instanzen nach ${ersteMs} und ${zweiteMs} ms, zaehlt der laengste Wert`, async (t) => {
    const { ergebnis, urteil } = await laufeMitNeustart(t, { deployFlushMs: ersteMs, zweiteFlushMs: zweiteMs });
    assert.equal(ergebnis.q10?.abschaltMs, Math.max(ersteMs, zweiteMs));
    assert.deepEqual(urteil.gruende, gruende);
  });
}

const istAbschluss = ({ text }) => text.startsWith("[shutdown] Alle Schreibvorgänge abgeschlossen");
const istSigterm = ({ text }) => text.includes("Signal SIGTERM");
const ohneZeile = (welche, betroffen = NEUE_INSTANZ) => (zeilen) => zeilen.filter((zeile) => zeile.instanz !== betroffen || !welche(zeile));
const stattAbschluss = (text) => (zeilen) => zeilen.map((zeile) => (zeile.instanz === NEUE_INSTANZ && istAbschluss(zeile) ? { ...zeile, text } : zeile));
const GESAMTFRIST = "[shutdown] Gesamtfrist abgelaufen - Exit 1";
const DEPLOY_UMSCHALTEN_KURZ_VOR_GRENZE_MS = 14 * MINUTE_MS;
const DEPLOY_UMSCHALTEN_NACH_GRENZE_MS = 16 * MINUTE_MS;

const FEHLGESCHLAGENE_DEPLOYS = [
  ["Render den Deploy mit 403 ablehnt", "deploy_abgelehnt", { deployAntwort: () => json({ message: "forbidden" }, HTTP_VERBOTEN) }],
  ["Render den Deploy mit 500 beantwortet", "deploy_abgelehnt", { deployAntwort: () => json({}, HTTP_SERVERFEHLER) }],
  ["Render beim Deploy nicht erreichbar ist", "deploy_abgelehnt", { deployAntwort: keineVerbindung }],
  ["nach dem Deploy nie eine neue Instanz antwortet", "deploy_umschalten_fehlt", { deployUmschaltenNachMs: NIE_MS }],
  ["die neue Instanz erst 16 Minuten nach dem Deploy antwortet", "deploy_umschalten_fehlt", { deployUmschaltenNachMs: DEPLOY_UMSCHALTEN_NACH_GRENZE_MS }],
  ["die SIGTERM-Zeile der alten Instanz fehlt", "deploy_abschaltsignal_fehlt", { logs: ohneZeile(istSigterm) }],
  ["Render nach dem Deploy keine Logs mehr liefert", "deploy_abschaltsignal_fehlt", { logStoerung: (nummer, { deploy }) => (deploy === undefined ? undefined : json({}, HTTP_SERVERFEHLER)) }],
  ["die Abschlusszeile der alten Instanz fehlt", "deploy_abschluss_fehlt", { logs: ohneZeile(istAbschluss) }],
  ["die alte Instanz erst mit Ablauf der Gesamtfrist endet", "deploy_abschluss_fehlt", { logs: stattAbschluss(GESAMTFRIST) }],
  ["ein letzter Schreibvorgang der alten Instanz scheitert", "deploy_abschluss_fehlt", { logs: stattAbschluss("[shutdown] Schreibvorgang FEHLGESCHLAGEN - Datenverlust moeglich: Verbindung weg") }],
  ["von zwei alten Instanzen eine keine Abschlusszeile hat", "deploy_abschluss_fehlt", { zweiteFlushMs: ABSCHALT_MS, logs: ohneZeile(istAbschluss, ZWEITE_NEUE_INSTANZ) }],
  ["von zwei alten Instanzen eine kein SIGTERM meldet", "deploy_abschaltsignal_fehlt", { zweiteFlushMs: ABSCHALT_MS, logs: ohneZeile(istSigterm, ZWEITE_NEUE_INSTANZ) }],
];

for (const [name, grund, faelle] of FEHLGESCHLAGENE_DEPLOYS) {
  test(`Lastlauf ausfall: die Last laeuft zu Ende und der Lauf ist rot mit ${grund}, wenn ${name}, und q9 bleibt belegt`, async (t) => {
    const { ergebnis, urteil, welt } = await laufeMitNeustart(t, faelle);
    assert.equal(welt.stand.k6EndeMs, K6_LAUF_MS);
    assert.deepEqual(urteil, { gruen: false, gruende: [grund] });
    assert.equal(ergebnis.q10.abschaltMs, null, "ohne vollstaendigen Beleg nennt q10 keine Abschaltzeit");
    assert.equal(ergebnis.q9.probe, "gruen");
    assert.ok(ergebnis.q9.ueberstanden >= 1);
    assert.equal(ergebnis.anrufe.length, ANRUFE);
  });
}

test("Lastlauf ausfall: laeuft nach dem letzten Flush beim Abmelden noch die Gesamtfrist ab, endete die alte Instanz nicht von selbst und der Lauf ist rot", async (t) => {
  const logs = (zeilen, { deploy }) => (deploy === undefined ? zeilen : [...zeilen, { um: deploy.sigterm + GRENZE_MS, instanz: NEUE_INSTANZ, text: GESAMTFRIST }]);
  const { urteil } = await laufeMitNeustart(t, { logs });
  assert.deepEqual(urteil, { gruen: false, gruende: ["deploy_abschluss_fehlt"] });
});

for (const [name, faelle] of [
  ["Render den Deploy mit 202 nur einreiht", { deployAntwort: () => new Response("", { status: HTTP_EINGEREIHT }) }],
  ["das Umschalten erst 14 Minuten nach dem Deploy kommt", { deployUmschaltenNachMs: DEPLOY_UMSCHALTEN_KURZ_VOR_GRENZE_MS }],
]) {
  test(`Lastlauf ausfall: der Deploy ist belegt und der Lauf gruen, auch wenn ${name}`, async (t) => {
    const { ergebnis, urteil } = await laufeMitNeustart(t, faelle);
    assert.deepEqual(urteil, { gruen: true, gruende: [] });
    assert.equal(ergebnis.q10?.abschaltMs, ABSCHALT_MS);
  });
}

test("Lastlauf ausfall: laeuft nach dem Deploy ein anderer Commit, ist der Lauf rot mit stand_gewechselt", async (t) => {
  const { urteil } = await laufeMitNeustart(t, { healthz: ({ normal, nachDeploy }) => (nachDeploy ? { ...normal, commit: FREMDER_COMMIT } : undefined) });
  assert.deepEqual(urteil, { gruen: false, gruende: ["stand_gewechselt"] });
});

test("Lastlauf ausfall: ist der Neustart in Minute 15 noch nicht abgeschlossen, geht auch spaeter kein Deploy heraus und der Lauf ist rot mit deploy_ausgelassen", async (t) => {
  const welt = baueWelt(t, { umschaltenNachMs: 9 * MINUTE_MS });
  const { ergebnis, urteil } = await welt.laufe();
  keinDeployGeprueft(welt);
  assert.equal(welt.stand.k6EndeMs, K6_LAUF_MS);
  assert.deepEqual(urteil, { gruen: false, gruende: ["deploy_ausgelassen"] });
  assert.ok(ergebnis.q9.ueberstanden >= 1, "der Neustart selbst bleibt belegt");
  assert.equal(ergebnis.q10.abschaltMs, null);
});

test("Lastlauf ausfall: bricht k6 zwischen Neustart und Deploy ab, endet der Lauf mit dessen Fehler und deployt nicht mehr", async (t) => {
  const welt = baueWelt(t, { k6FehlerNachMs: 8 * MINUTE_MS });
  await assert.rejects(welt.laufe(), /k6 endete mit 107/);
  keinDeployGeprueft(welt);
});

const GRUEN = /gr(?:ü|ue)n/i;
const ROT = /\brot\b/i;
for (const [name, faelle, q9, q10, code] of [
  ["beides belegt ist", {}, GRUEN, GRUEN, 0],
  ["nur die alte Instanz beim Deploy zu lange braucht", { deployFlushMs: GRENZE_MS }, GRUEN, ROT, 1],
  ["Render nur den Deploy ablehnt", { deployAntwort: () => json({}, HTTP_SERVERFEHLER) }, GRUEN, ROT, 1],
  ["nur beim Neustart kein Anruf das Abschalten erlebte", { anrufe: ohne(({ kennung }) => kennung >= UEBERSTANDEN_AB && kennung <= UEBERSTANDEN_BIS) }, ROT, GRUEN, 1],
  ["der Neustart scheitert und der Deploy deshalb ausfaellt", { neustartAntwort: () => json({}, HTTP_SERVERFEHLER) }, ROT, ROT, 1],
]) {
  test(`Lastlauf ausfall: die Zusammenfassung nennt Q9 und Q10 in je einer Zeile mit eigenem Urteil, wenn ${name}`, async (t) => {
    const lauf = await baueWelt(t, faelle).laufe();
    for (const [frage, farbe] of [["Q9", q9], ["Q10", q10]]) {
      const { code: endete, zeilen } = zusammenfassung(lauf, frage);
      assert.equal(endete, code);
      assert.equal(zeilen.length, 1, `genau eine Zeile fuer ${frage}`);
      assert.match(zeilen[0], farbe);
      assert.doesNotMatch(zeilen[0], farbe === ROT ? GRUEN : ROT);
      if (frage === "Q10" && farbe === GRUEN) assert.match(zeilen[0], new RegExp(`\\b${ABSCHALT_MS}\\b`), "die Zeile nennt die Abschaltzeit in ms");
    }
  });
}
