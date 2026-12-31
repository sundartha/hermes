import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, JE_AUFTRAG_EINE_EIGENE, NEUER_WEG, neuerAnfang, neuesZiel, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE = { timeout: 120_000 };
const DOPPELSCHUTZ_VORBEI_MS = 181_000;
const ALLE_PLAETZE_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || nr, 'elevenlabs', 't_voll_' || nr, 'infinity' FROM generate_series(1, 4) AS nr`;
const PLAETZE_FREIGEBEN_SQL = "DELETE FROM leitungsplatz WHERE call_id LIKE 'voll_%'";

const naechsteAuftragsantworten = [];
const hermes = await starteHermes(dateiKontext(), {
  env: { ...NEUER_WEG, WEBHOOK_ZUSTELLUNG_SECRET },
  gespraechskennung: JE_AUFTRAG_EINE_EIGENE,
  startantwort: () => naechsteAuftragsantworten.shift(),
});
const { srv, anbieter } = hermes;

beforeEach(() => neuerAnfang(srv));

async function starteNeuenAnruf(server, ziel) {
  const { status, koerper } = await starteAnruf(server, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  assert.notEqual(koerper.deduplicated, true, "Vorbedingung: Es entsteht ein neuer Anruf");
  return koerper.callId;
}

const meldungVon = ({ signer }, { ziel, leitung = `leitung_${ziel}`, ...angaben }) => leitungsmeldung(signer, { von: EIGENE_NUMMER, an: ziel, leitung, ...angaben });
const melde = (server, angaben) => stelleMeldungZu(server.srv, meldungVon(server, angaben));

async function statusFuerKunden(server, callId) {
  const ergebnis = await readToolResult(await mcpPost(`${server.localUrl}/mcp`, null, toolCall("get_call_status", { call_id: callId, language: "de" })));
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis.structuredContent.status;
}

const auftraegeAn = (ziel) => anbieter.elevenLabsAuftraege().filter(({ to_number: an }) => an === ziel).length;
const gespeichert = async (callId) => (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);
const spaeter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();

async function zweiOffeneAnrufe(ziel) {
  const aelterer = await starteNeuenAnruf(srv, ziel);
  await uhrVorstellen(srv, DOPPELSCHUTZ_VORBEI_MS);
  const neuerer = await starteNeuenAnruf(srv, ziel);
  const { startedAt } = await gespeichert(neuerer);
  const beideKlingelnUm = spaeter(startedAt, 1_000);
  await uhrVorstellen(srv, 2_000);
  const staende = async () => ({ aelterer: await statusFuerKunden(srv, aelterer), neuerer: await statusFuerKunden(srv, neuerer) });
  return { staende, beideKlingelnUm };
}

test("Hebt der Angerufene ab, sieht der Kunde das Gespräch als laufend, und als Abhebezeit gilt die von Telnyx gemeldete", ZEITGRENZE, async () => {
  const ziel = neuesZiel();
  const callId = await starteNeuenAnruf(srv, ziel);
  const { startedAt } = await gespeichert(callId);
  const abgehobenUm = spaeter(startedAt, 7_000);
  await uhrVorstellen(srv, 10_000);

  assert.equal(await melde(hermes, { ziel, typ: "call.initiated", um: spaeter(startedAt, 1_000) }), 200);
  assert.equal(await statusFuerKunden(srv, callId), "dialing", "solange es klingelt");
  assert.equal(await melde(hermes, { ziel, typ: "call.answered", um: abgehobenUm }), 200);

  assert.equal(await statusFuerKunden(srv, callId), "in_progress");
  assert.equal((await gespeichert(callId)).answeredAt, abgehobenUm);
});

test("Ist das Abheben die erste Meldung zu einem Anruf, findet sie ihn trotzdem", ZEITGRENZE, async () => {
  const ziel = neuesZiel();
  const callId = await starteNeuenAnruf(srv, ziel);

  assert.equal(await melde(hermes, { ziel, typ: "call.answered" }), 200);

  assert.equal(await statusFuerKunden(srv, callId), "in_progress");
});

test("Hebt der Angerufene ab, bevor ElevenLabs auf den Auftrag geantwortet hat, läuft das Gespräch, und die Gesprächskennung kommt danach dazu", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const tor = Promise.withResolvers();
  t.after(() => tor.resolve());
  naechsteAuftragsantworten.push(tor.promise);
  const start = starteAnruf(srv, ziel);
  await srv.warteBis(t, () => auftraegeAn(ziel) === 1, [anbieter.ereignisse]);
  const { id } = (await srv.leseSpeicher()).calls.find(({ to }) => to === ziel);

  assert.equal(await melde(hermes, { ziel, typ: "call.answered" }), 200);
  assert.equal(await statusFuerKunden(srv, id), "in_progress", "vor der Antwort von ElevenLabs");
  tor.resolve({ status: 200, koerper: { success: true, message: "Success", conversation_id: "conv_spaete_antwort", sip_call_id: "sip_1" } });
  assert.equal((await start).status, 200);

  assert.equal(await statusFuerKunden(srv, id), "in_progress", "nach der Antwort von ElevenLabs");
  assert.equal((await gespeichert(id)).elevenlabsConversationId, "conv_spaete_antwort");
});

test("Startet ein Anruf erst, als eine Leitung frei wird, finden ihn die Meldungen von Telnyx ebenso", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  await srv.sql(ALLE_PLAETZE_BELEGEN_SQL);
  const callId = await starteNeuenAnruf(srv, ziel);
  assert.equal(auftraegeAn(ziel), 0, "Vorbedingung: Der Anruf wartet auf eine Leitung");
  await srv.sql(PLAETZE_FREIGEBEN_SQL);
  await srv.warteBis(t, async () => Boolean((await gespeichert(callId)).elevenlabsConversationId), [anbieter.ereignisse]);

  assert.equal(await melde(hermes, { ziel, typ: "call.answered" }), 200);

  assert.equal(await statusFuerKunden(srv, callId), "in_progress");
});

test("Sind zwei Anrufe mit denselben Nummern offen, gehört die erste neue Leitung zum neueren und die zweite zum älteren", ZEITGRENZE, async () => {
  const ziel = neuesZiel();
  const { staende, beideKlingelnUm: um } = await zweiOffeneAnrufe(ziel);

  assert.equal(await melde(hermes, { ziel, typ: "call.answered", leitung: "erste_neue_leitung", um }), 200);
  assert.deepEqual(await staende(), { aelterer: "dialing", neuerer: "in_progress" }, "nach der ersten Leitung");
  assert.equal(await melde(hermes, { ziel, typ: "call.answered", leitung: "zweite_neue_leitung", um }), 200);

  assert.deepEqual(await staende(), { aelterer: "in_progress", neuerer: "in_progress" }, "nach der zweiten Leitung");
});

test("Meldet Telnyx dieselbe Leitung mehrmals, bleibt sie bei ihrem Anruf, und ein zweiter Anruf mit denselben Nummern klingelt weiter", ZEITGRENZE, async () => {
  const ziel = neuesZiel();
  const { staende, beideKlingelnUm: um } = await zweiOffeneAnrufe(ziel);

  assert.equal(await melde(hermes, { ziel, typ: "call.initiated", um }), 200);
  assert.equal(await melde(hermes, { ziel, typ: "call.answered", um }), 200);
  assert.equal(await melde(hermes, { ziel, typ: "call.answered", um }), 200);

  assert.deepEqual(await staende(), { aelterer: "dialing", neuerer: "in_progress" });
});

for (const { fall, angaben } of [
  { fall: "über eine fremde Verbindung", angaben: { verbindung: "fremde_verbindung" } },
  { fall: "zu einer anderen Zielnummer", angaben: { an: "+4915112997456" } },
  { fall: "von einer anderen Absendernummer", angaben: { von: "+4915112997401" } },
])
  test(`Kommt eine Meldung ${fall}, bestätigt Hermes sie, und der offene Anruf klingelt weiter`, ZEITGRENZE, async () => {
    const ziel = neuesZiel();
    const callId = await starteNeuenAnruf(srv, ziel);

    assert.equal(await melde(hermes, { ziel, typ: "call.answered", ...angaben }), 200);

    assert.equal(await statusFuerKunden(srv, callId), "dialing");
  });

async function nachNeustartMitOffenemAnruf(t, { ziel, env }) {
  const { srv: vorher, signer } = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteNeuenAnruf(vorher, ziel);
  const server = await vorher.neustart({ env });
  t.after(() => server.stop());
  return { neuGestartet: { srv: server, signer }, callId };
}

test("Kennt ein Server keine eigene Verbindung, bestätigt er jede Meldung ohne Anrufkennung und ändert nichts, auch wenn die Meldung keine Verbindung nennt", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const { neuGestartet, callId } = await nachNeustartMitOffenemAnruf(t, { ziel, env: { TELNYX_SIP_TRUNK_CONNECTION_ID: "" } });

  assert.equal(await melde(neuGestartet, { ziel, typ: "call.answered" }), 200);
  assert.equal(await melde(neuGestartet, { ziel, typ: "call.answered", verbindung: "" }), 200);
  assert.equal(await melde(neuGestartet, { ziel, typ: "call.answered", verbindung: null }), 200);

  assert.equal(await statusFuerKunden(neuGestartet.srv, callId), "dialing");
});

test("Steht ein Server selbst auf der heutigen Methode, verarbeitet er trotzdem die Meldungen eines Anrufs, den ElevenLabs gewählt hat", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const { neuGestartet, callId } = await nachNeustartMitOffenemAnruf(t, { ziel, env: { OUTBOUND_WEG: "telnyx_vorspann" } });

  assert.equal(await melde(neuGestartet, { ziel, typ: "call.answered" }), 200);

  assert.equal(await statusFuerKunden(neuGestartet.srv, callId), "in_progress");
});

test("Kann Hermes die Datenbank nicht lesen, legt es nicht auf, sondern antwortet 503, und wenn Telnyx dieselbe Meldung danach wiederholt, wird sie verarbeitet", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const callId = await starteNeuenAnruf(srv, ziel);
  const meldung = meldungVon(hermes, { ziel, typ: "call.answered" });
  const aufgelegtVorher = anbieter.auflegebefehle().length;
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "anrufstart_marker", bei: "lesen" });

  const waehrendDerStoerung = await stelleMeldungZu(srv, meldung);
  await stoerung.zurueckziehen();

  assert.equal(waehrendDerStoerung, 503);
  assert.deepEqual(anbieter.auflegebefehle().slice(aufgelegtVorher), [], "Auflegebefehle an Telnyx");
  assert.equal(await statusFuerKunden(srv, callId), "dialing", "nach der ersten Zustellung");
  assert.equal(await stelleMeldungZu(srv, meldung), 200, "zweite Zustellung derselben Meldung");
  assert.equal(await statusFuerKunden(srv, callId), "in_progress");
});
