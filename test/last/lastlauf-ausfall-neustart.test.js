import assert from "node:assert/strict";
import { test } from "node:test";

import { meldeLauf } from "../../scripts/last/staging.mjs";
import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import {
  ALTE_INSTANZ,
  baueWelt,
  FREMDE_INSTANZ,
  FREMDER_COMMIT,
  GESPRAECH_MS,
  json,
  keineVerbindung,
  RENDER_STANDARD,
  SEKUNDE_MS,
  START_MS,
  UMGEBUNG,
} from "./render-neustart-welt.js";

const MINUTE_MS = 60_000;
const NEUSTART_AB_MS = 5 * MINUTE_MS;
const NEUSTART_SPIELRAUM_MS = 5000;
const K6_LAUF_MS = 2_300_000;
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
const NEUSTART = { methode: "POST", pfad: `/services/${STAGING_DIENST}/restart` };

const aendere = (kennung, felder) => (anrufe) => anrufe.map((anruf) => (anruf.kennung === kennung ? { ...anruf, ...felder } : anruf));
const ohne = (weg) => (anrufe) => anrufe.filter((anruf) => !weg(anruf));
const HAENGT = { ende: null, status: null, result_state: null, result_reason: null, objective_achieved: null, zusammenfassung: false };
const ABGEBROCHEN = { status: "failed" };
const ANDERES_ERGEBNIS = { result_state: "not_done", result_reason: "declined", objective_achieved: false };
const ERGEBNIS_WIE_AUSGEHEND = { result_state: "done_confirmed", result_reason: null, objective_achieved: true };

function neustartGeprueft(welt) {
  assert.deepEqual(
    welt.geaendert().map(({ methode, pfad }) => ({ methode, pfad })),
    [NEUSTART],
    "der Lauf startet Staging genau einmal ueber die Render-API neu und aendert dort sonst nichts",
  );
}

async function laufeMitNeustart(t, faelle) {
  const welt = baueWelt(t, faelle);
  const lauf = await welt.laufe();
  neustartGeprueft(welt);
  return { ...lauf, welt };
}

function zusammenfassung(lauf) {
  const angehaengt = [];
  const code = meldeLauf(lauf, { GITHUB_STEP_SUMMARY: "zusammenfassung.md" }, { schreibe: () => {}, haengeAn: (datei, text) => angehaengt.push(text), ausgabe: () => {} });
  return { code, zeilen: angehaengt.join("").split("\n").filter((zeile) => /\bQ9\b/.test(zeile)) };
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
const UMSCHALTEN_KURZ_VOR_GRENZE_MS = 9 * MINUTE_MS;
const UMSCHALTEN_NACH_GRENZE_MS = 11 * MINUTE_MS;
const NIE_MS = 100 * MINUTE_MS;
const ALT_ANTWORTET_NOCHMAL_AB_MS = 54_000;
const ALT_ANTWORTET_NOCHMAL_BIS_MS = 59_000;

const TROTZDEM_GRUEN = [
  ["Render die Logzeilen ueber mehrere Seiten verteilt", { logs: (zeilen, { sigterm, flush }) => (sigterm === undefined ? zeilen : [...zeilen, ...rauschen(sigterm - SEKUNDE_MS), ...rauschen(flush + 1)]) }],
  ["die Logzeilen erst Minuten spaeter ankommen", { logVerzugMs: LOG_KURZ_VOR_GRENZE_MS }],
  ["der erste Logabruf mit 502 scheitert", { logStoerung: (nummer) => (nummer === 1 ? json({}, HTTP_GATEWAY) : undefined) }],
  ["der erste Logabruf keine Verbindung bekommt", { logStoerung: (nummer) => (nummer === 1 ? keineVerbindung() : undefined) }],
  ["das Umschalten erst nach 9 Minuten kommt", { umschaltenNachMs: UMSCHALTEN_KURZ_VOR_GRENZE_MS }],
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
  ["die Abschlusszeile der alten Instanz fehlt", "abschluss_fehlt", nurZeilen(({ instanz, text }) => instanz !== ALTE_INSTANZ || !text.startsWith("[shutdown] Finaler"))],
  ["die Logzeilen nur unter einer anderen Instanz stehen", "abschaltsignal_fehlt", { logs: (zeilen) => zeilen.map((zeile) => ({ ...zeile, instanz: FREMDE_INSTANZ })) }],
  ["die Logzeilen erst nach der Grenze von 5 Minuten ankommen", "abschaltsignal_fehlt", { logVerzugMs: LOG_NACH_GRENZE_MS }],
  ["Render die Logs nie liefert", "abschaltsignal_fehlt", { logStoerung: () => json({}, HTTP_SERVERFEHLER) }],
];

for (const [name, grund, faelle] of FEHLGESCHLAGENE_NEUSTARTS) {
  test(`Lastlauf ausfall: die Last laeuft zu Ende und der Lauf ist rot mit ${grund}, wenn ${name}`, async (t) => {
    const { ergebnis, urteil, welt } = await laufeMitNeustart(t, faelle);
    assert.equal(welt.stand.k6EndeMs, K6_LAUF_MS);
    assert.ok(urteil.gruende.includes(grund), `der Grund ${grund} fehlt, waren ${urteil.gruende.join(", ")}`);
    assert.equal(urteil.gruen, false);
    assert.equal(ergebnis.anrufe.length, ANRUFE, "das Ergebnis der Anrufe bleibt sichtbar");
  });
}

test("Lastlauf ausfall: laeuft die neue Instanz mit einem anderen Commit, ist der Lauf rot mit stand_gewechselt", async (t) => {
  const { urteil } = await laufeMitNeustart(t, { healthz: ({ normal, neu }) => (neu ? { ...normal, commit: FREMDER_COMMIT } : undefined) });
  assert.ok(urteil.gruende.includes("stand_gewechselt"), `waren ${urteil.gruende.join(", ")}`);
  assert.equal(urteil.gruen, false);
});

const KURZ_SICHTBAR_MS = 6000;
for (const [name, abMs] of [
  ["2 Minuten nach dem Start, vor dem Neustart", 2 * MINUTE_MS],
  ["in Minute 20, lange nach dem Neustart", 20 * MINUTE_MS],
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
  ["RENDER_API_KEY fehlt", {}, ohneSchluessel(undefined), /Staging-Lastlauf abgebrochen: RENDER_API_KEY_fehlt/],
  ["RENDER_API_KEY leer ist", {}, ohneSchluessel("  "), /Staging-Lastlauf abgebrochen: RENDER_API_KEY_fehlt/],
  ["der Dienst bei Render die Adresse der Produktion hat", { dienst: { serviceDetails: { url: "https://vodafone-agent.onrender.com" } } }, {}, /Staging-Lastlauf abgebrochen: render_dienst_unerwartet/],
  ["der Dienst bei Render keine Adresse nennt", { dienst: { serviceDetails: undefined } }, {}, /Staging-Lastlauf abgebrochen: render_dienst_unerwartet/],
  ["Render den Dienst nicht kennt", { dienstFehlt: true }, {}, /Staging-Lastlauf abgebrochen: render_dienst_unerwartet/],
  ["Auto-Deploy auf commit steht", { dienst: { autoDeploy: "yes", autoDeployTrigger: "commit" } }, {}, /Staging-Lastlauf abgebrochen: autodeploy_an/],
  ["Auto-Deploy auf checksPass steht", { dienst: { autoDeploy: "yes", autoDeployTrigger: "checksPass" } }, {}, /Staging-Lastlauf abgebrochen: autodeploy_an/],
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
  neustartGeprueft(welt);
  assert.deepEqual(urteil, { gruen: true, gruende: [] });
});

for (const art of ["kurz", "last", "spitze", "dauer"]) {
  for (const [name, schluessel] of [["ohne", undefined], ["mit", UMGEBUNG.RENDER_API_KEY]]) {
    test(`Lastlauf ${art}: laeuft ${name} RENDER_API_KEY, fragt Render nie und braucht kein abgeschaltetes Auto-Deploy`, async (t) => {
      const welt = baueWelt(t, { dienst: { autoDeployTrigger: "commit" } });
      const { ergebnis, urteil } = await welt.laufe({ umgebung: { ...UMGEBUNG, ART: art, RENDER_API_KEY: schluessel } });
      assert.deepEqual(welt.stand.render, []);
      assert.deepEqual(urteil, { gruen: true, gruende: [] });
      assert.equal(Object.hasOwn(ergebnis, "q9"), false);
    });
  }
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
