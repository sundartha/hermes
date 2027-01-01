import assert from "node:assert/strict";
import { test } from "node:test";

import { AUSWERTUNG } from "../../src/begriffe/auswertung.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { makePostgresFristen } from "../../src/store/eingang.js";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { BOOTSTRAP_TENANT_ID, makePgTestStore } from "../pg-helpers.js";

const SEKUNDE_MS = 1000;
const MINUTE_MS = 60_000;
const ERSTES_ERGEBNIS = "Termin am Dienstag um 14 Uhr vereinbart.";

steuereTestUhr({ art: "anhalten" });
const vergehen = (ms) => steuereTestUhr({ art: "vorstellen", ms });
const inMs = (ms) => new Date(jetztMs() + ms).toISOString();

const NUR_AGENT = [["agent", "Guten Tag, hier spricht ein KI-Assistent."]];
const BEIDE_SPRECHEN = [...NUR_AGENT, ["caller", "Dienstag um 14 Uhr passt."]];

async function aufgelegt(store, gespraech = BEIDE_SPRECHEN) {
  const { id } = store.createCall({ direction: "outbound", from: "+4930555000300", to: "+4915112349923", goal: "Termin", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(id);
  await store.recordCostProfile(id, KOSTENPROFIL.TELNYX_OUTBOUND_EL_WAEHLT);
  await store.markAnswered(id);
  for (const [rolle, text] of gespraech) await store.addTranscript(id, rolle, text);
  await store.endCallRecord(id, "completed");
  return store.leseCall(id);
}

const ergebnis = ({ summary = ERSTES_ERGEBNIS, actionItems = [], imPosteingang = false } = {}) => ({ summary, result: null, actionItems, imPosteingang });
const aufgabenTexte = async (store) => (await store.exportTenantDataGelesen(BOOTSTRAP_TENANT_ID)).actionItems.map(({ text }) => text);

async function offeneAbfragen(runner) {
  const fristen = makePostgresFristen(runner);
  const faellig = await fristen.faellige({ art: "abfrage", limitJeMandant: 10, leaseMs: SEKUNDE_MS });
  return faellig.map(({ callId }) => callId);
}

test("Kommt eine zweite Bewertung an, nachdem das Ergebnis schon gespeichert ist, bleibt das erste Ergebnis, und ihre Aufgabe steht nicht in der Liste", async () => {
  const { store } = await makePgTestStore();
  const { id } = await aufgelegt(store);
  await store.zusammenfassungAbschliessen(id, ergebnis({ actionItems: ["Termin eintragen"] }));

  const gespeichert = await store.zusammenfassungAbschliessen(id, ergebnis({ summary: "Verspätete Bewertung.", actionItems: ["Praxis zurückrufen"] }));

  assert.equal(gespeichert, false);
  assert.equal((await store.leseCall(id)).summary, ERSTES_ERGEBNIS);
  assert.deepEqual(await aufgabenTexte(store), ["Termin eintragen"]);
});

for (const [fall, imPosteingang] of [["für den Posteingang bestimmt", true], ["nicht für den Posteingang bestimmt", false]]) {
  test(`Ist ein Anruf ${fall}, steht er mit dem gespeicherten Ergebnis ${imPosteingang ? "" : "nicht "}dort`, async () => {
    const { store } = await makePgTestStore();
    const { id } = await aufgelegt(store);

    await store.zusammenfassungAbschliessen(id, ergebnis({ imPosteingang }));

    assert.equal((await store.leseCall(id)).inboxEntryAt !== null, imPosteingang);
  });
}

const ABSCHLUESSE = [
  ["das Ergebnis gespeichert ist", (store, call) => store.zusammenfassungAbschliessen(call.id, ergebnis())],
  ["feststeht, dass keine Auswertung möglich ist", (store, call) => store.ergebnisSchliessen(call, AUSWERTUNG.NICHT_MOEGLICH)],
];
for (const [fall, abschliessen] of ABSCHLUESSE) {
  test(`Sobald ${fall}, ist das Transkript gelöscht und gilt als geschlossen`, async () => {
    const { store } = await makePgTestStore();
    const call = await aufgelegt(store);
    assert.equal(await store.transkriptGeschlossen(call.id), false, "Vorbedingung: nach dem Auflegen ist das Transkript noch offen");

    await abschliessen(store, call);

    assert.deepEqual((await store.leseCall(call.id)).transcript, []);
    assert.equal(await store.transkriptGeschlossen(call.id), true);
  });

  test(`Sobald ${fall}, holt Hermes das Gespräch nicht noch einmal ab`, async () => {
    const { store, runner } = await makePgTestStore();
    const call = await aufgelegt(store);
    vergehen(60 * MINUTE_MS);
    assert.deepEqual(await offeneAbfragen(runner), [call.id], "Vorbedingung: vor dem Abschluss ist der Abruf fällig");

    await abschliessen(store, call);
    vergehen(60 * MINUTE_MS);

    assert.deepEqual(await offeneAbfragen(runner), []);
  });
}

test("Steht fest, dass keine Auswertung möglich ist, macht ein späteres Schließen daraus keine fertige Auswertung", async () => {
  const { store } = await makePgTestStore();
  const call = await aufgelegt(store);
  await store.ergebnisSchliessen(call, AUSWERTUNG.NICHT_MOEGLICH);

  await store.ergebnisSchliessen(call, AUSWERTUNG.FERTIG);

  assert.equal((await store.leseCall(call.id)).auswertung, AUSWERTUNG.NICHT_MOEGLICH);
});

const NUR_AGENT_IM_EXPORT = [
  ["Ist das Gespräch ausgewertet und nur der Agent hat gesprochen, steht im Datenexport, dass niemand geantwortet hat", AUSWERTUNG.FERTIG, true],
  ["Fehlt ein Teil des Gesprächs, lässt der Datenexport offen, ob jemand geantwortet hat", AUSWERTUNG.NICHT_MOEGLICH, null],
];
for (const [verhalten, abschluss, menuOnly] of NUR_AGENT_IM_EXPORT) {
  test(verhalten, async () => {
    const { store } = await makePgTestStore();
    const call = await aufgelegt(store, NUR_AGENT);

    await store.ergebnisSchliessen(call, abschluss);

    const { calls } = await store.exportTenantDataGelesen(BOOTSTRAP_TENANT_ID);
    assert.deepEqual(calls.map((anruf) => ({ id: anruf.id, menuOnly: anruf.menuOnly })), [{ id: call.id, menuOnly }]);
  });
}

const NACH_DER_LOESCHUNG = [
  ["beginnt keine Bewertung mehr", (store, id) => store.zusammenfassungBelegen(id)],
  ["gilt ein spät eintreffendes Ergebnis nicht als gespeichert", (store, id) => store.zusammenfassungAbschliessen(id, ergebnis({ actionItems: ["Termin eintragen"] }))],
];
for (const [folge, versuchen] of NACH_DER_LOESCHUNG) {
  test(`Sind die Anrufe eines Kunden gelöscht, während einer noch ausgewertet wird, ${folge}`, async () => {
    const { store } = await makePgTestStore();
    const { id } = await aufgelegt(store);
    await store.anrufeDesKundenLoeschen(BOOTSTRAP_TENANT_ID);

    assert.equal(await versuchen(store, id), false);
  });
}

test("Eine gescheiterte Bewertung wird nach 5 Minuten und dann nach 30 Minuten wiederholt, ein viertes Mal nicht", async () => {
  const { store } = await makePgTestStore();
  const { id } = await aufgelegt(store);
  const versuche = [];
  for (const [nach, wartenMs] of [["sofort", 0], ["4:59 min", 5 * MINUTE_MS - SEKUNDE_MS], ["5 min", SEKUNDE_MS], ["29:59 min", 30 * MINUTE_MS - SEKUNDE_MS], ["30 min", SEKUNDE_MS], ["weitere 24 h", 24 * 60 * MINUTE_MS]]) {
    vergehen(wartenMs);
    versuche.push([nach, await store.zusammenfassungBelegen(id)]);
  }

  assert.deepEqual(versuche, [["sofort", true], ["4:59 min", false], ["5 min", true], ["29:59 min", false], ["30 min", true], ["weitere 24 h", false]]);
});

test("Bricht eine Bewertung ohne Ergebnis ab, nimmt Hermes sie nach 5 Minuten wieder auf und nicht früher", async () => {
  const { store, runner } = await makePgTestStore();
  const call = await aufgelegt(store);
  vergehen(60 * MINUTE_MS);
  await store.ergebnisBeanspruchen(call, inMs(MINUTE_MS));
  await store.zusammenfassungBelegen(call.id);

  vergehen(5 * MINUTE_MS - SEKUNDE_MS);
  assert.deepEqual(await offeneAbfragen(runner), [], "nach 4:59 min");
  vergehen(SEKUNDE_MS);
  assert.deepEqual(await offeneAbfragen(runner), [call.id], "nach 5 min");
});

test("Erst nach dem dritten Versuch gilt die Bewertung als erschöpft", async () => {
  const { store } = await makePgTestStore();
  const { id } = await aufgelegt(store);
  const erschoepft = [];
  for (let nr = 1; nr <= 3; nr += 1) {
    await store.zusammenfassungBelegen(id);
    erschoepft.push(await store.zusammenfassungVerbraucht(id));
    vergehen(30 * MINUTE_MS);
  }

  assert.deepEqual(erschoepft, [false, false, true]);
});

test("Holt Hermes ein Gespräch gerade ab, löst die Meldung von ElevenLabs keinen zweiten Abruf aus; kommt von dem ersten nichts mehr, übernimmt die Meldung", async () => {
  const { store } = await makePgTestStore();
  const call = await aufgelegt(store);
  vergehen(60 * MINUTE_MS);
  const GESPRAECH_FEHLT = { gespraechGesichert: false, auswertbar: true };

  assert.deepEqual(await store.ergebnisBeanspruchen(call, inMs(MINUTE_MS)), GESPRAECH_FEHLT);
  assert.equal(await store.ergebnisFuerMeldungBeanspruchen(call, inMs(MINUTE_MS)), null, "der erste Abruf läuft noch");
  vergehen(MINUTE_MS);
  assert.deepEqual(await store.ergebnisFuerMeldungBeanspruchen(call, inMs(MINUTE_MS)), GESPRAECH_FEHLT);
});

test("Läuft ein Abruf schon, beansprucht ein zweiter Lauf dasselbe Gespräch nicht", async () => {
  const { store } = await makePgTestStore();
  const call = await aufgelegt(store);
  vergehen(60 * MINUTE_MS);
  await store.ergebnisBeanspruchen(call, inMs(MINUTE_MS));

  assert.equal(await store.ergebnisBeanspruchen(call, inMs(MINUTE_MS)), null);
});

test("Wird der Abruf verschoben, ist das Gespräch ab dem neuen Zeitpunkt wieder frei, auch für die Meldung von ElevenLabs", async () => {
  const { store } = await makePgTestStore();
  const call = await aufgelegt(store);
  vergehen(60 * MINUTE_MS);
  await store.ergebnisBeanspruchen(call, inMs(30 * MINUTE_MS));

  await store.ergebnisVerschieben(call, inMs(5 * MINUTE_MS));

  assert.equal(await store.ergebnisBeanspruchen(call, inMs(MINUTE_MS)), null, "vor dem neuen Zeitpunkt ruft Hermes nicht ab");
  assert.notEqual(await store.ergebnisFuerMeldungBeanspruchen(call, inMs(MINUTE_MS)), null, "die Meldung bringt das Gespräch mit und wartet nicht");
});

const STAENDE = [
  ["nach dem ersten Versuch", 1, { gespraechGesichert: true, auswertbar: true }],
  ["nach dem dritten Versuch", 3, { gespraechGesichert: true, auswertbar: false }],
];
for (const [fall, anzahl, erwartet] of STAENDE) {
  test(`Der nächste Lauf ${fall} holt das Gespräch nicht neu und ${erwartet.auswertbar ? "bewertet es noch einmal" : "bewertet es nicht mehr"}, und eine späte Meldung von ElevenLabs ändert nichts`, async () => {
    const { store } = await makePgTestStore();
    const call = await aufgelegt(store);
    for (let nr = 0; nr < anzahl; nr += 1) {
      await store.zusammenfassungBelegen(call.id);
      vergehen(30 * MINUTE_MS);
    }

    assert.equal(await store.ergebnisFuerMeldungBeanspruchen(call, inMs(MINUTE_MS)), null);
    assert.deepEqual(await store.ergebnisBeanspruchen(call, inMs(MINUTE_MS)), erwartet);
  });
}

test("Ist das Transkript gelöscht, bevor eine Bewertung gelang, gilt das Gespräch als nicht mehr auswertbar", async () => {
  const { store } = await makePgTestStore();
  const call = await aufgelegt(store);
  await store.purgeTranscript(call.id);
  vergehen(60 * MINUTE_MS);

  assert.deepEqual(await store.ergebnisBeanspruchen(call, inMs(MINUTE_MS)), { gespraechGesichert: false, auswertbar: false });
});
