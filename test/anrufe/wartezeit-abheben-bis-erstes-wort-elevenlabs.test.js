import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { hintergrundDesKindes } from "../gemeinsam/kind-fragen.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { messwerteUmgebung, wartezeitenBisJetzt } from "../gemeinsam/wartezeit-export.js";
import { WERFENDE_WARTEZEIT_UMGEBUNG, gescheiterteMessungen } from "../gemeinsam/wartezeit-wirft.js";
import { uhrStellen, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { beauftragt, melde, messungAbJetzt, spaeter, starteGemessen } from "./elevenlabs-waehlt-gemessen.js";
import { JE_AUFTRAG_EINE_EIGENE, NEUER_WEG, neuerAnfang, neuesZiel } from "./elevenlabs-waehlt-hermes.js";
import { legeEingehendenAnrufAn, meldeEndstatus, werkzeug } from "./gespraech-nach-auflegen.js";
import { gleichzeitigZugestellt } from "./gleichzeitig-zugestellt.js";
import { adminAdresse, mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";
import { BESETZT, NACH_GESPRAECH_AUFGELEGT, leitungsmeldung, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { ERSTER_ABRUF_NACH_MS, LETZTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZWEI_SERVER = { timeout: 180_000 };
const STRECKE = "abheben_bis_erstes_wort";
const ZUSAMMENFASSUNG = "Termin am Donnerstag um 10 Uhr vereinbart.";
const EINGEHENDER_ANRUF = "call_erstes_wort_eingehend";
const EINGEHEND_ABGEHOBEN_VOR_MS = 90_000;
const AUFGELEGT_NACH_MS = 70_000;
const ANRUF_SQL = "SELECT from_e164 AS von, started_at FROM call WHERE id = $1";
const SCHREIBEN_SPERREN_SQL = "LOCK TABLE call IN SHARE MODE";

const unixS = (iso) => Date.parse(iso) / 1_000;
const ANGERUFENER = { role: "user", message: "Hallo?", time_in_call_secs: 1 };
const WERKZEUGAUFRUF = { role: "agent", message: null, time_in_call_secs: 1 };
const agentSpricht = (nachS) => ({ role: "agent", message: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel.", time_in_call_secs: nachS });
const fertig = ({ beginn, zeilen }) => ({
  status: "done",
  transcript: zeilen,
  metadata: { call_duration_secs: 60, error: null, ...(beginn && { start_time_unix_secs: unixS(beginn) }) },
});

async function starteMitGespraechen(t, { env } = {}) {
  const modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
  t.after(() => modell.close());
  const gespraeche = {};
  const hermes = await starteGemessen(t, {
    env: { ANTHROPIC_BASE_URL: modell.url, FRISTEN_TAKT_MS: "50", ELEVENLABS_RESULT_POLL_MS: "100", ...env },
    fertigeGespraeche: gespraeche,
    gespraechskennung: JE_AUFTRAG_EINE_EIGENE,
  });
  const gespraechIst = (kennung, gespraech) => {
    gespraeche[kennung] = gespraech;
  };
  return { ...hermes, gespraechIst };
}

const gemeinsam = await starteMitGespraechen(dateiKontext());

beforeEach(() => neuerAnfang(gemeinsam.srv));

const ergebnisVon = (t, { srv }, callId) =>
  srv.warteBis(t, async () => {
    const stand = await werkzeug(srv, "get_call_result", { call_id: callId });
    return stand.result_pending ? null : stand;
  });

async function gespraechGefuehrt(hermes, { beginnNachMs = 10_000, zeilen, ohneBeginn = false }) {
  const anruf = await beauftragt(hermes);
  const nach = (ms) => spaeter(anruf.startedAt, ms);
  hermes.gespraechIst(anruf.elevenlabsConversationId, fertig({ beginn: ohneBeginn ? null : nach(beginnNachMs), zeilen }));
  await uhrVorstellen(hermes.srv, AUFGELEGT_NACH_MS + ERSTER_ABRUF_NACH_MS);
  assert.equal(await melde(hermes, anruf, { typ: "call.initiated", um: nach(2_000) }), 200);
  assert.equal(await melde(hermes, anruf, { typ: "call.answered", um: nach(10_000), gewaehltUm: nach(2_000) }), 200);
  assert.equal(await melde(hermes, anruf, { typ: "call.hangup", um: nach(AUFGELEGT_NACH_MS), ursache: NACH_GESPRAECH_AUFGELEGT }), 200);
  return anruf;
}

test("Ein Anruf vom Auftrag bis zum Ergebnis hat je Strecke genau eine Wartezeit: 2 Sekunden bis zur Wahl, 3 vom Abheben bis zum ersten Wort des Agenten, 60 vom Auflegen bis zum Ergebnis", ZEITGRENZE, async (t) => {
  const hermes = gemeinsam;
  const bisGewaehlt = await messungAbJetzt(t, hermes, "auftrag_bis_gewaehlt");
  const bisErstesWort = await messungAbJetzt(t, hermes, "abheben_bis_erstes_wort");
  const bisErgebnis = await messungAbJetzt(t, hermes, "auflegen_bis_ergebnis");

  const { id } = await gespraechGefuehrt(hermes, { zeilen: [ANGERUFENER, WERKZEUGAUFRUF, agentSpricht(3), agentSpricht(20)] });
  assert.equal((await ergebnisVon(t, hermes, id)).result_summary, ZUSAMMENFASSUNG);

  const jeStrecke = {
    auftrag_bis_gewaehlt: await bisGewaehlt(),
    abheben_bis_erstes_wort: await bisErstesWort(),
    auflegen_bis_ergebnis: await bisErgebnis(),
  };
  assert.deepEqual(jeStrecke, {
    auftrag_bis_gewaehlt: { werte: 1, sekunden: 2 },
    abheben_bis_erstes_wort: { werte: 1, sekunden: 3 },
    auflegen_bis_ergebnis: { werte: 1, sekunden: 60 },
  });
});

async function besetzt(_t, hermes) {
  const anruf = await beauftragt(hermes);
  hermes.gespraechIst(anruf.elevenlabsConversationId, fertig({ beginn: anruf.startedAt, zeilen: [] }));
  await uhrVorstellen(hermes.srv, 20_000);
  assert.equal(await melde(hermes, anruf, { typ: "call.hangup", um: spaeter(anruf.startedAt, 15_000), ursache: BESETZT }), 200);
  await hermes.srv.hintergrund.abwarten();
}

const gefuehrtMit = (angaben) => async (t, hermes) => {
  const { id } = await gespraechGefuehrt(hermes, angaben);
  await ergebnisVon(t, hermes, id);
};

async function eingehenderAnruf(t, hermes) {
  const { srv, signer } = hermes;
  const { jetztMs } = await neuerAnfang(srv);
  const abgehoben = new Date(jetztMs - EINGEHEND_ABGEHOBEN_VOR_MS).toISOString();
  hermes.gespraechIst(`conv_${EINGEHENDER_ANRUF}`, fertig({ beginn: abgehoben, zeilen: [agentSpricht(2), ANGERUFENER] }));
  await legeEingehendenAnrufAn(srv.sql, { callId: EINGEHENDER_ANRUF, tenantId: BOOTSTRAP_TENANT_ID, jetztMs });
  assert.equal(await meldeEndstatus(srv, { callId: EINGEHENDER_ANRUF, signer, jetztMs }), 200);
  await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
  assert.equal((await ergebnisVon(t, hermes, EINGEHENDER_ANRUF)).result_summary, ZUSAMMENFASSUNG);
}

for (const { fall, ohneWert } of [
  { fall: "Hebt niemand ab", ohneWert: besetzt },
  { fall: "Spricht der Agent im ganzen Gespräch nicht", ohneWert: gefuehrtMit({ zeilen: [ANGERUFENER, WERKZEUGAUFRUF] }) },
  { fall: "Liegt das erste Wort laut ElevenLabs 8 Sekunden vor dem Abheben", ohneWert: gefuehrtMit({ beginnNachMs: 0, zeilen: [agentSpricht(2), ANGERUFENER] }) },
  { fall: "Nennt ElevenLabs den Beginn des Gesprächs nicht", ohneWert: gefuehrtMit({ ohneBeginn: true, zeilen: [agentSpricht(2), ANGERUFENER] }) },
  { fall: "Ruft jemand bei Hermes an", ohneWert: eingehenderAnruf },
])
  test(`${fall}, misst Hermes keine Wartezeit bis zum ersten Wort; der nächste ausgehende Anruf mit 3 Sekunden ist der einzige Wert`, ZEITGRENZE, async (t) => {
    const hermes = gemeinsam;
    const gemessen = await messungAbJetzt(t, hermes, STRECKE);

    await ohneWert(t, hermes);
    const { id } = await gespraechGefuehrt(hermes, { zeilen: [agentSpricht(3), ANGERUFENER] });
    await ergebnisVon(t, hermes, id);

    assert.deepEqual(await gemessen(), { werte: 1, sekunden: 3 });
  });

test("Lässt sich das Gespräch beim ersten Versuch nicht ganz speichern und gelingt es beim zweiten, gibt es trotzdem genau eine Wartezeit bis zum ersten Wort", ZEITGRENZE, async (t) => {
  const hermes = gemeinsam;
  const { srv, anbieter } = hermes;
  const gemessen = await messungAbJetzt(t, hermes, STRECKE);
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "transcript_segment", bei: "INSERT", hoechstens: 1 });

  const { id, elevenlabsConversationId } = await gespraechGefuehrt(hermes, { zeilen: [agentSpricht(3), ANGERUFENER] });
  await srv.warteBis(t, async () => (await stoerung.treffer()) === 1, [anbieter.ereignisse]);
  await srv.hintergrund.abwarten();
  await stoerung.beheben();
  await uhrVorstellen(srv, LETZTER_ABRUF_NACH_MS - ERSTER_ABRUF_NACH_MS);
  assert.equal((await ergebnisVon(t, hermes, id)).result_summary, ZUSAMMENFASSUNG);

  assert.equal(anbieter.gespraechsabfragen(elevenlabsConversationId), 2, "Vorbedingung: Hermes hat das Gespräch zweimal geholt");
  assert.deepEqual(await gemessen(), { werte: 1, sekunden: 3 });
});

test("Scheitert das Messen der Wartezeit, bekommt der Kunde trotzdem sein Ergebnis", ZEITGRENZE, async (t) => {
  const hermes = await starteMitGespraechen(t, { env: WERFENDE_WARTEZEIT_UMGEBUNG });
  await neuerAnfang(hermes.srv);

  const { id } = await gespraechGefuehrt(hermes, { zeilen: [agentSpricht(3), ANGERUFENER] });

  assert.equal((await ergebnisVon(t, hermes, id)).result_summary, ZUSAMMENFASSUNG);
  await messungAbJetzt(t, hermes, STRECKE);
  assert.equal(gescheiterteMessungen(hermes.srv), 3, "Vorbedingung: das Messen ist auf jeder der drei Strecken einmal gescheitert");
});

function gehalteneGespraechsantworten() {
  const gehalten = [];
  return {
    anzahl: () => gehalten.length,
    halte: () => {
      const antwort = Promise.withResolvers();
      gehalten.push(antwort);
      return antwort.promise;
    },
    gibFrei: (nr, koerper) => gehalten[nr].resolve({ status: 200, koerper }),
  };
}

test("Sichern zwei Server dasselbe Gespräch gleichzeitig, ergeben ihre Messwerte zusammen genau eine Wartezeit bis zum ersten Wort", ZWEI_SERVER, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const signer = makeTelnyxSigner();
  const ziel = neuesZiel();
  const modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
  t.after(() => modell.close());
  const beideEmpfaenger = [await startEmpfaenger(), await startEmpfaenger()];
  t.after(() => Promise.all(beideEmpfaenger.map((einer) => einer.stop())));
  const env = { ...NEUER_WEG, SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64, ANTHROPIC_BASE_URL: modell.url };
  const antworten = gehalteneGespraechsantworten();
  await mitZweiHermesAufPostgres(t, { env, envJeInstanz: beideEmpfaenger.map(messwerteUmgebung), gespraechsantwort: antworten.halte }, async ({ a, b, anbieter, db, sql }) => {
    const beginn = new Date(nowSeconds() * 1_000).toISOString();
    const laeufe = [a, b].map(({ child }) => hintergrundDesKindes(child));
    for (const lauf of laeufe) await lauf.anhalten();
    for (const server of [a, b]) await uhrStellen(server, beginn);
    const { status, koerper } = await starteAnruf(a, ziel);
    assert.equal(status, 200, JSON.stringify(koerper));
    const [{ von, started_at: beauftragtUm }] = (await sql(ANRUF_SQL, [koerper.callId])).rows;
    const nach = (ms) => spaeter(beauftragtUm, ms);
    await uhrVorstellen(a, AUFGELEGT_NACH_MS + ERSTER_ABRUF_NACH_MS);
    await uhrVorstellen(b, AUFGELEGT_NACH_MS + ERSTER_ABRUF_NACH_MS);
    const anLeitung = { leitung: "leitung_1", von, an: ziel };
    assert.equal(await stelleMeldungZu(a, leitungsmeldung(signer, { ...anLeitung, typ: "call.answered", um: nach(10_000) })), 200);
    assert.equal(await stelleMeldungZu(a, leitungsmeldung(signer, { ...anLeitung, typ: "call.hangup", um: nach(AUFGELEGT_NACH_MS), ursache: NACH_GESPRAECH_AUFGELEGT })), 200);

    const ersterLauf = laeufe[0].starte("fristen");
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => antworten.anzahl() === 1);
    await uhrVorstellen(b, 60_000);
    const zweiterLauf = laeufe[1].starte("fristen");
    await warteBis(t, { quellen: [anbieter.ereignisse] }, () => antworten.anzahl() === 2);

    const gespraech = fertig({ beginn: nach(10_000), zeilen: [agentSpricht(3), ANGERUFENER] });
    const sichere = (nr, lauf) => () => {
      antworten.gibFrei(nr, gespraech);
      return lauf;
    };
    await gleichzeitigZugestellt(t, { adresse: adminAdresse(db.adresse), sperre: SCHREIBEN_SPERREN_SQL }, [sichere(0, ersterLauf), sichere(1, zweiterLauf)]);

    const jeServer = await Promise.all(beideEmpfaenger.map((einer) => wartezeitenBisJetzt(t, einer, STRECKE)));
    const zusammen = { werte: jeServer[0].werte + jeServer[1].werte, sekunden: jeServer[0].sekunden + jeServer[1].sekunden };
    assert.deepEqual(zusammen, { werte: 1, sekunden: 3 }, `gemessen je Server: ${JSON.stringify(jeServer)}`);
  });
});
