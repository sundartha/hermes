import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997455";
const DOPPELSCHUTZ_VORBEI_MS = 181_000;
const ALLE_PLAETZE_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || nr, 'elevenlabs', 't_voll_' || nr, 'infinity' FROM generate_series(1, 4) AS nr`;
const PLAETZE_FREIGEBEN_SQL = "DELETE FROM leitungsplatz WHERE call_id LIKE 'voll_%'";

async function starteAnrufAnsZiel(srv) {
  const { status, koerper } = await starteAnruf(srv, ZIEL);
  assert.equal(status, 200, JSON.stringify(koerper));
  assert.notEqual(koerper.deduplicated, true, "Vorbedingung: Es entsteht ein neuer Anruf");
  return koerper.callId;
}

const melde = ({ srv, signer }, angaben) => stelleMeldungZu(srv, leitungsmeldung(signer, { von: EIGENE_NUMMER, an: ZIEL, ...angaben }));

async function statusFuerKunden(srv, callId) {
  const ergebnis = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_status", { call_id: callId, language: "de" })));
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis.structuredContent.status;
}

const gespeichert = async (srv, callId) => (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);
const spaeter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();

async function zweiOffeneAnrufe(t) {
  const kennungen = ["conv_aelter", "conv_neuer"];
  const startantwort = async () => ({ status: 200, koerper: { success: true, message: "Success", conversation_id: kennungen.shift(), sip_call_id: "sip_1" } });
  const hermes = await starteHermes(t, { env: NEUER_WEG, startantwort });
  await uhrAnhalten(hermes.srv);
  const aelterer = await starteAnrufAnsZiel(hermes.srv);
  await uhrVorstellen(hermes.srv, DOPPELSCHUTZ_VORBEI_MS);
  const neuerer = await starteAnrufAnsZiel(hermes.srv);
  const { startedAt } = await gespeichert(hermes.srv, neuerer);
  const beideKlingelnUm = spaeter(startedAt, 1_000);
  await uhrVorstellen(hermes.srv, 2_000);
  const staende = async () => ({ aelterer: await statusFuerKunden(hermes.srv, aelterer), neuerer: await statusFuerKunden(hermes.srv, neuerer) });
  return { hermes, staende, beideKlingelnUm };
}

test("Hebt der Angerufene ab, sieht der Kunde das Gespräch als laufend, und als Abhebezeit gilt die von Telnyx gemeldete", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const { srv } = hermes;
  await uhrAnhalten(srv);
  const callId = await starteAnrufAnsZiel(srv);
  const { startedAt } = await gespeichert(srv, callId);
  const abgehobenUm = spaeter(startedAt, 7_000);
  await uhrVorstellen(srv, 10_000);

  assert.equal(await melde(hermes, { typ: "call.initiated", leitung: "leitung_1", um: spaeter(startedAt, 1_000) }), 200);
  assert.equal(await statusFuerKunden(srv, callId), "dialing", "solange es klingelt");
  assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_1", um: abgehobenUm }), 200);

  assert.equal(await statusFuerKunden(srv, callId), "in_progress");
  assert.equal((await gespeichert(srv, callId)).answeredAt, abgehobenUm);
});

test("Ist das Abheben die erste Meldung zu einem Anruf, findet sie ihn trotzdem", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteAnrufAnsZiel(hermes.srv);

  assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_1" }), 200);

  assert.equal(await statusFuerKunden(hermes.srv, callId), "in_progress");
});

test("Hebt der Angerufene ab, bevor ElevenLabs auf den Auftrag geantwortet hat, läuft das Gespräch, und die Gesprächskennung kommt danach dazu", ZEITGRENZE, async (t) => {
  const tor = Promise.withResolvers();
  t.after(() => tor.resolve());
  const hermes = await starteHermes(t, { env: NEUER_WEG, startantwort: () => tor.promise });
  const { srv, anbieter } = hermes;
  const start = starteAnruf(srv, ZIEL);
  await srv.warteBis(t, () => anbieter.elevenLabsAuftraege().length === 1, [anbieter.ereignisse]);
  const { id } = (await srv.leseSpeicher()).calls.find(({ to }) => to === ZIEL);

  assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_1" }), 200);
  assert.equal(await statusFuerKunden(srv, id), "in_progress", "vor der Antwort von ElevenLabs");
  tor.resolve();
  assert.equal((await start).status, 200);

  assert.equal(await statusFuerKunden(srv, id), "in_progress", "nach der Antwort von ElevenLabs");
  assert.equal((await gespeichert(srv, id)).elevenlabsConversationId, "conv_1");
});

test("Startet ein Anruf erst, als eine Leitung frei wird, finden ihn die Meldungen von Telnyx ebenso", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const { srv, anbieter } = hermes;
  await srv.sql(ALLE_PLAETZE_BELEGEN_SQL);
  const callId = await starteAnrufAnsZiel(srv);
  assert.equal(anbieter.elevenLabsAuftraege().length, 0, "Vorbedingung: Der Anruf wartet auf eine Leitung");
  await srv.sql(PLAETZE_FREIGEBEN_SQL);
  await srv.warteBis(t, async () => (await gespeichert(srv, callId)).elevenlabsConversationId === "conv_1", [anbieter.ereignisse]);

  assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_1" }), 200);

  assert.equal(await statusFuerKunden(srv, callId), "in_progress");
});

test("Sind zwei Anrufe mit denselben Nummern offen, gehört die erste neue Leitung zum neueren und die zweite zum älteren", ZEITGRENZE, async (t) => {
  const { hermes, staende, beideKlingelnUm: um } = await zweiOffeneAnrufe(t);

  assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_1", um }), 200);
  assert.deepEqual(await staende(), { aelterer: "dialing", neuerer: "in_progress" }, "nach der ersten Leitung");
  assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_2", um }), 200);

  assert.deepEqual(await staende(), { aelterer: "in_progress", neuerer: "in_progress" }, "nach der zweiten Leitung");
});

test("Meldet Telnyx dieselbe Leitung mehrmals, bleibt sie bei ihrem Anruf, und ein zweiter Anruf mit denselben Nummern klingelt weiter", ZEITGRENZE, async (t) => {
  const { hermes, staende, beideKlingelnUm: um } = await zweiOffeneAnrufe(t);

  assert.equal(await melde(hermes, { typ: "call.initiated", leitung: "leitung_1", um }), 200);
  assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_1", um }), 200);
  assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_1", um }), 200);

  assert.deepEqual(await staende(), { aelterer: "dialing", neuerer: "in_progress" });
});

for (const { fall, angaben } of [
  { fall: "über eine fremde Verbindung", angaben: { verbindung: "fremde_verbindung" } },
  { fall: "zu einer anderen Zielnummer", angaben: { an: "+4915112997456" } },
  { fall: "von einer anderen Absendernummer", angaben: { von: "+4915112997401" } },
])
  test(`Kommt eine Meldung ${fall}, bestätigt Hermes sie, und der offene Anruf klingelt weiter`, ZEITGRENZE, async (t) => {
    const hermes = await starteHermes(t, { env: NEUER_WEG });
    const callId = await starteAnrufAnsZiel(hermes.srv);

    assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_1", ...angaben }), 200);

    assert.equal(await statusFuerKunden(hermes.srv, callId), "dialing");
  });

test("Kennt ein Server keine eigene Verbindung, bestätigt er jede Meldung ohne Anrufkennung und ändert nichts, auch wenn die Meldung keine Verbindung nennt", ZEITGRENZE, async (t) => {
  const { srv: mitVerbindung, signer } = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteAnrufAnsZiel(mitVerbindung);
  const srv = await mitVerbindung.neustart({ env: { TELNYX_SIP_TRUNK_CONNECTION_ID: "" } });
  t.after(() => srv.stop());

  assert.equal(await melde({ srv, signer }, { typ: "call.answered", leitung: "leitung_1" }), 200);
  assert.equal(await melde({ srv, signer }, { typ: "call.answered", leitung: "leitung_1", verbindung: "" }), 200);
  assert.equal(await melde({ srv, signer }, { typ: "call.answered", leitung: "leitung_1", verbindung: null }), 200);

  assert.equal(await statusFuerKunden(srv, callId), "dialing");
});

test("Steht ein Server selbst auf der heutigen Methode, verarbeitet er trotzdem die Meldungen eines Anrufs, den ElevenLabs gewählt hat", ZEITGRENZE, async (t) => {
  const { srv: neuerWeg, signer } = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteAnrufAnsZiel(neuerWeg);
  const srv = await neuerWeg.neustart({ env: { OUTBOUND_WEG: "telnyx_vorspann" } });
  t.after(() => srv.stop());

  assert.equal(await melde({ srv, signer }, { typ: "call.answered", leitung: "leitung_1" }), 200);

  assert.equal(await statusFuerKunden(srv, callId), "in_progress");
});

test("Kann Hermes die Datenbank nicht lesen, legt es nicht auf, sondern antwortet 503, und wenn Telnyx dieselbe Meldung danach wiederholt, wird sie verarbeitet", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, WEBHOOK_ZUSTELLUNG_SECRET } });
  const { srv, anbieter, signer } = hermes;
  const callId = await starteAnrufAnsZiel(srv);
  const meldung = leitungsmeldung(signer, { typ: "call.answered", leitung: "leitung_1", von: EIGENE_NUMMER, an: ZIEL });
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "anrufstart_marker", bei: "lesen" });

  const waehrendDerStoerung = await stelleMeldungZu(srv, meldung);
  await stoerung.zurueckziehen();

  assert.equal(waehrendDerStoerung, 503);
  assert.deepEqual(anbieter.auflegebefehle(), [], "Auflegebefehle an Telnyx");
  assert.equal(await statusFuerKunden(srv, callId), "dialing", "nach der ersten Zustellung");
  assert.equal(await stelleMeldungZu(srv, meldung), 200, "zweite Zustellung derselben Meldung");
  assert.equal(await statusFuerKunden(srv, callId), "in_progress");
});
