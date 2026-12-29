import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { lesenDesAnrufs, liestNur, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { messwerteUmgebung, wartezeitenBisJetzt } from "../gemeinsam/wartezeit-export.js";
import { WERFENDE_WARTEZEIT_UMGEBUNG, gescheiterteMessungen } from "../gemeinsam/wartezeit-wirft.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { makeTelnyxSigner } from "../helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { werkzeug } from "./gespraech-nach-auflegen.js";
import { ZUORDNUNG_SPERREN_SQL, gleichzeitigZugestellt } from "./gleichzeitig-zugestellt.js";
import { adminAdresse, mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";
import { BESETZT, NACH_GESPRAECH_AUFGELEGT, leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZWEI_SERVER = { timeout: 180_000 };
const STRECKE = "auftrag_bis_gewaehlt";
const ZIEL = "+4915112997488";
const ANDERES_ZIEL = "+4915112997489";
const KEIN_WERT = { werte: 0, sekunden: 0 };
const ALLE_PLAETZE_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || nr, 'elevenlabs', 't_voll_' || nr, 'infinity' FROM generate_series(1, 4) AS nr`;
const PLAETZE_FREIGEBEN_SQL = "DELETE FROM leitungsplatz WHERE call_id LIKE 'voll_%'";
const ANRUF_SQL = "SELECT from_e164 AS von, started_at FROM call WHERE id = $1";

const spaeter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();

async function starteGemessen(t, { env, ...angaben } = {}) {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, ...messwerteUmgebung(empfaenger), ...env }, ...angaben });
  await uhrAnhalten(hermes.srv);
  return { ...hermes, gemessen: (strecke = STRECKE) => wartezeitenBisJetzt(t, empfaenger, strecke) };
}

async function beauftragt({ srv }, ziel = ZIEL) {
  const { status, koerper } = await starteAnruf(srv, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  const { calls } = await srv.leseSpeicher();
  return calls.find(({ id }) => id === koerper.callId);
}

const melde = ({ srv, signer }, { to: an }, angaben) => stelleMeldungZu(srv, leitungsmeldung(signer, { leitung: "leitung_1", von: EIGENE_NUMMER, an, ...angaben }));

const gewaehlt = (hermes, anruf, { nachMs, ...angaben }) => melde(hermes, anruf, { typ: "call.initiated", um: spaeter(anruf.startedAt, nachMs), ...angaben });

const statusFuerKunden = async ({ srv }, { id }) => (await werkzeug(srv, "get_call_status", { call_id: id })).status;

test("Wählt Telnyx 2 Sekunden nach dem Auftrag, misst Hermes für das ganze Gespräch genau eine Wartezeit von 2 Sekunden", ZEITGRENZE, async (t) => {
  const hermes = await starteGemessen(t);
  const anruf = await beauftragt(hermes);
  await uhrVorstellen(hermes.srv, 30_000);

  assert.equal(await gewaehlt(hermes, anruf, { nachMs: 2_000 }), 200);
  assert.equal(await melde(hermes, anruf, { typ: "call.answered", um: spaeter(anruf.startedAt, 9_000), gewaehltUm: spaeter(anruf.startedAt, 2_000) }), 200);
  assert.equal(await melde(hermes, anruf, { typ: "call.hangup", um: spaeter(anruf.startedAt, 29_000), ursache: NACH_GESPRAECH_AUFGELEGT }), 200);

  assert.deepEqual(await hermes.gemessen(), { werte: 1, sekunden: 2 });
});

test("Wartet der Anruf 5 Sekunden auf eine freie Leitung und wird 2 Sekunden danach gewählt, misst Hermes 7 Sekunden", ZEITGRENZE, async (t) => {
  const hermes = await starteGemessen(t);
  const { srv, anbieter } = hermes;
  await srv.sql(ALLE_PLAETZE_BELEGEN_SQL);
  const anruf = await beauftragt(hermes);
  assert.equal(anbieter.elevenLabsAuftraege().length, 0, "Vorbedingung: Der Anruf wartet auf eine Leitung");
  await uhrVorstellen(srv, 5_000);
  await srv.sql(PLAETZE_FREIGEBEN_SQL);
  await srv.warteBis(t, () => anbieter.elevenLabsAuftraege().length === 1, [anbieter.ereignisse]);
  await uhrVorstellen(srv, 2_000);

  assert.equal(await gewaehlt(hermes, anruf, { nachMs: 7_000 }), 200);

  assert.deepEqual(await hermes.gemessen(), { werte: 1, sekunden: 7 });
});

test("Kommt das Abheben vor der Wahl an und nennt deren Zeitpunkt, zählen die 2 Sekunden bis zur Wahl und nicht das Klingeln", ZEITGRENZE, async (t) => {
  const hermes = await starteGemessen(t);
  const anruf = await beauftragt(hermes);
  await uhrVorstellen(hermes.srv, 20_000);

  assert.equal(await melde(hermes, anruf, { typ: "call.answered", um: spaeter(anruf.startedAt, 15_000), gewaehltUm: spaeter(anruf.startedAt, 2_000) }), 200);
  assert.equal(await gewaehlt(hermes, anruf, { nachMs: 2_000 }), 200);

  assert.deepEqual(await hermes.gemessen(), { werte: 1, sekunden: 2 });
});

test("Kommt das Abheben vor der Wahl an und nennt deren Zeitpunkt nicht, misst Hermes nichts; der nächste Anruf mit 3 Sekunden ist der einzige Wert", ZEITGRENZE, async (t) => {
  const hermes = await starteGemessen(t);
  const ohneZeitpunkt = await beauftragt(hermes);
  await uhrVorstellen(hermes.srv, 20_000);
  assert.equal(await melde(hermes, ohneZeitpunkt, { typ: "call.answered", um: spaeter(ohneZeitpunkt.startedAt, 15_000) }), 200);
  assert.equal(await gewaehlt(hermes, ohneZeitpunkt, { nachMs: 2_000 }), 200);

  const naechster = await beauftragt(hermes, ANDERES_ZIEL);
  assert.equal(await gewaehlt(hermes, naechster, { nachMs: 3_000, leitung: "leitung_2" }), 200);

  assert.deepEqual(await hermes.gemessen(), { werte: 1, sekunden: 3 });
});

test("Lehnt ElevenLabs den Auftrag ab, misst Hermes nichts; der nächste Anruf mit 3 Sekunden ist der einzige Wert", ZEITGRENZE, async (t) => {
  const antworten = [{ status: 422, koerper: { detail: "invalid" } }];
  const hermes = await starteGemessen(t, { startantwort: async () => antworten.shift() });
  assert.equal((await starteAnruf(hermes.srv, ZIEL)).status, 502, "Vorbedingung: ElevenLabs lehnt den ersten Auftrag ab");

  const naechster = await beauftragt(hermes);
  assert.equal(await gewaehlt(hermes, naechster, { nachMs: 3_000 }), 200);

  assert.deepEqual(await hermes.gemessen(), { werte: 1, sekunden: 3 });
});

test("Bricht der Kunde ab, während der Anruf auf eine freie Leitung wartet, misst Hermes nichts; der nächste Anruf mit 3 Sekunden ist der einzige Wert", ZEITGRENZE, async (t) => {
  const hermes = await starteGemessen(t);
  const { srv } = hermes;
  await srv.sql(ALLE_PLAETZE_BELEGEN_SQL);
  const abgebrochen = await beauftragt(hermes);
  assert.equal((await abrufMitFrist(`${srv.localUrl}/api/calls/${abgebrochen.id}/cancel`, { method: "POST" })).status, 200);
  await srv.sql(PLAETZE_FREIGEBEN_SQL);

  const naechster = await beauftragt(hermes, ANDERES_ZIEL);
  assert.equal(await gewaehlt(hermes, naechster, { nachMs: 3_000 }), 200);

  assert.deepEqual(await hermes.gemessen(), { werte: 1, sekunden: 3 });
});

test("Nimmt der Angerufene nicht ab, misst Hermes die Zeit bis zur Wahl, aber weder ein erstes Wort noch ein Ergebnis", ZEITGRENZE, async (t) => {
  const hermes = await starteGemessen(t);
  const anruf = await beauftragt(hermes);
  await uhrVorstellen(hermes.srv, 20_000);
  assert.equal(await gewaehlt(hermes, anruf, { nachMs: 2_000 }), 200);
  assert.equal(await melde(hermes, anruf, { typ: "call.hangup", um: spaeter(anruf.startedAt, 15_000), gewaehltUm: spaeter(anruf.startedAt, 2_000), ursache: BESETZT }), 200);
  assert.equal(await statusFuerKunden(hermes, anruf), "failed");
  await hermes.srv.hintergrund.abwarten();

  const jeStrecke = {
    auftrag_bis_gewaehlt: await hermes.gemessen("auftrag_bis_gewaehlt"),
    abheben_bis_erstes_wort: await hermes.gemessen("abheben_bis_erstes_wort"),
    auflegen_bis_ergebnis: await hermes.gemessen("auflegen_bis_ergebnis"),
  };

  assert.deepEqual(jeStrecke, { auftrag_bis_gewaehlt: { werte: 1, sekunden: 2 }, abheben_bis_erstes_wort: KEIN_WERT, auflegen_bis_ergebnis: KEIN_WERT });
});

test("Kann Hermes den Anruf bei der ersten Zustellung der Wahl nicht lesen und Telnyx wiederholt sie, gibt es trotzdem genau eine Wartezeit", ZEITGRENZE, async (t) => {
  const hermes = await starteGemessen(t, { env: { WEBHOOK_ZUSTELLUNG_SECRET } });
  const anruf = await beauftragt(hermes);
  const lesen = lesenDesAnrufs(anruf.id);
  const stoerung = await stoereDatenbank(t, hermes.srv.sql, { ...lesen, wenn: `${lesen.wenn} AND ${liestNur("call")}` });
  assert.equal(await gewaehlt(hermes, anruf, { nachMs: 2_000 }), 503, "Vorbedingung: die erste Zustellung scheitert");
  await stoerung.beheben();

  assert.equal(await gewaehlt(hermes, anruf, { nachMs: 2_000 }), 200);

  assert.deepEqual(await hermes.gemessen(), { werte: 1, sekunden: 2 });
});

test("Scheitert das Messen der Wartezeit, bekommt Telnyx trotzdem 200, und das Gespräch läuft", ZEITGRENZE, async (t) => {
  const hermes = await starteGemessen(t, { env: WERFENDE_WARTEZEIT_UMGEBUNG });
  const anruf = await beauftragt(hermes);

  assert.equal(await gewaehlt(hermes, anruf, { nachMs: 2_000 }), 200);
  assert.equal(await melde(hermes, anruf, { typ: "call.answered", um: spaeter(anruf.startedAt, 3_000) }), 200);

  assert.equal(await statusFuerKunden(hermes, anruf), "in_progress");
  await hermes.gemessen();
  assert.equal(gescheiterteMessungen(hermes.srv), 1, "Vorbedingung: das Messen der Wartezeit ist bei diesem Anruf einmal gescheitert");
});

test("Trifft dieselbe Wahl gleichzeitig auf zwei Servern ein und danach noch einmal, ergeben ihre Messwerte zusammen genau eine Wartezeit", ZWEI_SERVER, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const signer = makeTelnyxSigner();
  const beideEmpfaenger = [await startEmpfaenger(), await startEmpfaenger()];
  t.after(() => Promise.all(beideEmpfaenger.map((einer) => einer.stop())));
  const env = { ...NEUER_WEG, SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 };
  await mitZweiHermesAufPostgres(t, { env, envJeInstanz: beideEmpfaenger.map(messwerteUmgebung) }, async ({ a, b, db, sql }) => {
    const { status, koerper } = await starteAnruf(a, ZIEL);
    assert.equal(status, 200, JSON.stringify(koerper));
    const [{ von, started_at: beauftragtUm }] = (await sql(ANRUF_SQL, [koerper.callId])).rows;
    const meldung = leitungsmeldung(signer, { typ: "call.initiated", leitung: "leitung_1", von, an: ZIEL, um: spaeter(beauftragtUm, 2_000) });

    const antworten = await gleichzeitigZugestellt(t, { adresse: adminAdresse(db.adresse), sperre: ZUORDNUNG_SPERREN_SQL }, [() => stelleMeldungZu(a, meldung), () => stelleMeldungZu(b, meldung)]);
    assert.deepEqual([...antworten, await stelleMeldungZu(b, meldung)], [200, 200, 200]);

    const jeServer = await Promise.all(beideEmpfaenger.map((einer) => wartezeitenBisJetzt(t, einer, STRECKE)));
    const zusammen = { werte: jeServer[0].werte + jeServer[1].werte, sekunden: jeServer[0].sekunden + jeServer[1].sekunden };
    assert.deepEqual(zusammen, { werte: 1, sekunden: 2 }, `gemessen je Server: ${JSON.stringify(jeServer)}`);
  });
});
