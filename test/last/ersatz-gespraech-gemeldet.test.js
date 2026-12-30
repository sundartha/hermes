import assert from "node:assert/strict";
import test from "node:test";

import { mandantenAbruf, mitHermesAufPostgresMitMandanten, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { ELEVENLABS_MELDUNGEN_GEHEIMNIS, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
import { elevenLabsSignaturGueltig, gespraechsabrufe, gespraechsmeldungen, wartendAufMeldung } from "./ersatz-gespraech-gemeldet.js";
import { antworteMit, starteDurchleitung, starteEmpfaenger, starteErsatz, waehleAngerufenen, waehleElBein, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const MIT_HERMES = Object.freeze({ timeout: 90_000 });
const AGENT = "agent_ersatz_meldet";
const HERMES_NUMMER = "+4930555000312";
const GEGENUEBER = "+4915112340792";
const KURZES_GESPRAECH = Object.freeze({ gespraechMs: 1, mitschrift: "an" });
const MIT_GEHEIMNIS = Object.freeze({ ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS });
const VERBINDUNGSPLAN =
  `<Response><Dial><Sip statusCallback="https://hermes.example/voice/el-bein">` +
  `sip:${HERMES_NUMMER}@sip.rtc.elevenlabs.io?X-Hermes-Call-Binding=bindung-meldet</Sip></Dial></Response>`;

const nimmtAn = () => 200;

async function starteWelt(t, { geheimnis = MIT_GEHEIMNIS, antwortAufGespraech = nimmtAn } = {}) {
  const hermes = await starteEmpfaenger(t, (meldung, antwort) => {
    if (meldung.pfad === "/voice/incoming") {
      antwort.writeHead(200, { "content-type": "text/xml" });
      return antwort.end(VERBINDUNGSPLAN);
    }
    return antworteMit(antwort, meldung.pfad === "/webhooks/elevenlabs/meldungen" ? antwortAufGespraech(meldung) : 200);
  });
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: hermes.url, ELEVENLABS_AGENT_ID: AGENT, TELNYX_SIP_TRUNK_CONNECTION_ID: "verbindung_meldet", ...geheimnis }, KURZES_GESPRAECH);
  return { t, hermes, ersatz };
}

async function sende(ersatz, weg, koerper) {
  const [method, pfad] = weg.split(" ");
  const antwort = await ersatz.hole(pfad, {
    method,
    headers: { "content-type": "application/json", "xi-api-key": ERSATZ_ZUGANG_TESTWERT, ...ZUGANGS_KOPF },
    body: koerper && JSON.stringify(koerper),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, 200, `${weg} antwortet 200, bekam: ${text}`);
  return JSON.parse(text);
}

async function hermesWaehlt({ ersatz }, callId = "meldet") {
  await waehleAngerufenen(ersatz, { callId, von: HERMES_NUMMER, ziel: GEGENUEBER });
  await waehleElBein(ersatz, { callId, von: HERMES_NUMMER, agentId: AGENT, token: "bindung-meldet" });
  return `conv_${callId}`;
}

async function elevenLabsWaehlt({ ersatz }) {
  const nummer = await sende(ersatz, "POST /v1/convai/phone-numbers", { phone_number: HERMES_NUMMER, label: "Ersatz", provider: "sip_trunk", agent_id: AGENT });
  const auftrag = await sende(ersatz, "POST /v1/convai/sip-trunk/outbound-call", {
    agent_id: AGENT,
    agent_phone_number_id: nummer.phone_number_id,
    to_number: GEGENUEBER,
    conversation_initiation_client_data: { dynamic_variables: { sprache: "de" } },
  });
  return auftrag.conversation_id;
}

async function rufeHermesAn({ ersatz }) {
  const { data } = await sende(ersatz, "POST /ersatz/eingehend", { from: GEGENUEBER, to: HERMES_NUMMER });
  return `conv_in_${data.call_sid}`;
}

const zustellungenVon = ({ hermes }, gespraech) => gespraechsmeldungen(hermes).filter(({ daten }) => daten?.data?.conversation_id === gespraech);

const warteAufZustellungen = (welt, gespraech, anzahl) =>
  warteAufMeldungen(welt.t, welt.hermes, { worauf: `${anzahl}. Meldung des fertigen Gesprächs ${gespraech}`, bedingung: () => zustellungenVon(welt, gespraech).length >= anzahl });

for (const { fall, beginne } of [
  { fall: "ausgehenden Anrufs, den Hermes über Telnyx wählt", beginne: hermesWaehlt },
  { fall: "ausgehenden Anrufs, den ElevenLabs wählt", beginne: elevenLabsWaehlt },
  { fall: "eingehenden Anrufs", beginne: rufeHermesAn },
])
  test(`Endet das Gespräch eines ${fall}, meldet der Ersatz-Server es Hermes gültig signiert mit demselben Inhalt, den der Gesprächsabruf liefert`, ZEITGRENZE, async (t) => {
    const welt = await starteWelt(t);

    const gespraech = await beginne(welt);
    await warteAufZustellungen(welt, gespraech, 1);

    const [meldung] = zustellungenVon(welt, gespraech);
    assert.equal(elevenLabsSignaturGueltig(meldung), true, `gültige Signatur, bekam ${meldung.kopf["elevenlabs-signature"]}`);
    assert.equal(meldung.daten.type, "post_call_transcription");
    assert.equal(Number.isInteger(meldung.daten.event_timestamp), true, `event_timestamp in ganzen Sekunden, bekam ${meldung.daten.event_timestamp}`);
    assert.equal(meldung.daten.data.status, "done");
    assert.deepEqual(meldung.daten.data, await sende(welt.ersatz, `GET /v1/convai/conversations/${gespraech}`));
  });

test("Antwortet Hermes auf das gemeldete Gespräch mit 503, schickt der Ersatz-Server dieselbe Meldung gültig signiert noch einmal, und nach der 200 nicht mehr", ZEITGRENZE, async (t) => {
  const abgelehnt = new Set();
  const lehntErsteAb = ({ daten }) => {
    const { conversation_id: gespraech } = daten.data;
    if (abgelehnt.has(gespraech)) return 200;
    abgelehnt.add(gespraech);
    return 503;
  };
  const welt = await starteWelt(t, { antwortAufGespraech: lehntErsteAb });

  const gespraech = await hermesWaehlt(welt, "erneut");
  await warteAufZustellungen(welt, gespraech, 2);
  await warteAufZustellungen(welt, await hermesWaehlt(welt, "danach"), 2);

  const zustellungen = zustellungenVon(welt, gespraech);
  assert.equal(zustellungen.length, 2, "bis zur zweiten Meldung des späteren Gesprächs kam keine dritte");
  assert.equal(zustellungen[1].roh, zustellungen[0].roh, "die Wiederholung hat denselben Körper");
  assert.deepEqual(zustellungen.map(elevenLabsSignaturGueltig), [true, true]);
});

test("Ohne ELEVENLABS_WEBHOOK_SECRET startet der Ersatz-Server, nennt das fehlende Geheimnis genau einmal im Protokoll und meldet keine Gespräche", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, { geheimnis: {} });

  for (const callId of ["erstes", "zweites"]) {
    await hermesWaehlt(welt, callId);
    await warteAufMeldungen(t, welt.hermes, { worauf: `Kosten von ${callId}`, bedingung: (meldungen) => meldungen.some(({ ereignis, bein }) => ereignis === "call.cost" && bein === `cc_callee_${callId}`) });
  }

  assert.deepEqual(gespraechsmeldungen(welt.hermes), []);
  const protokoll = welt.ersatz.ausgabe();
  const nennungen = protokoll.match(/ELEVENLABS_WEBHOOK_SECRET/g) ?? [];
  assert.equal(nennungen.length, 1, `Nennungen von ELEVENLABS_WEBHOOK_SECRET, erwartet 1, bekam ${nennungen.length}, im Protokoll:\n${protokoll}`);
});

const MANDANT = Object.freeze({ id: "tenant_ersatz_meldet", sub: "sub-ersatz-meldet", e164: HERMES_NUMMER, ...kontingentSaat() });
const ABO_AKTIV_SQL = "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1";
const ERGEBNIS_SQL = `SELECT c.status, c.summary <> '' AS zusammengefasst, k.elevenlabs_mikro_usd > 0 AS betrag
  FROM call c LEFT JOIN anruf_kosten k ON k.call_id = c.id WHERE c.tenant_id = $1 AND c.summary IS NOT NULL`;

const hermesUmgebung = (ersatzUrl, telnyxSchluessel) => ({
  ...MIT_GEHEIMNIS,
  TELNYX_API_BASE: ersatzUrl,
  TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  TELNYX_PUBLIC_KEY: telnyxSchluessel,
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  ELEVENLABS_API_BASE: ersatzUrl,
  ELEVENLABS_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  ELEVENLABS_AGENT_ID: AGENT,
  ANTHROPIC_BASE_URL: ersatzUrl,
});

async function hermesRuftAn({ srv }) {
  const antwort = await mandantenAbruf(srv, MANDANT.sub).rufeAn(GEGENUEBER);
  assert.equal(antwort.status, 200, await antwort.text());
}

for (const { richtung, beginne } of [
  { richtung: "ausgehenden", beginne: hermesRuftAn },
  { richtung: "eingehenden", beginne: rufeHermesAn },
])
  test(`Läuft Hermes gegen den Ersatz-Server, entstehen Ergebnis und Betrag eines ${richtung} Anrufs aus dem gemeldeten Gespräch, ohne Takt, ohne Abruf und ohne dass Hermes eine Meldung mit einem Serverfehler ablehnt`, MIT_HERMES, async (t) => {
    if (!postgresVorhanden()) return t.skip("kein Postgres");
    const durchleitung = await starteDurchleitung(t);
    const ersatz = await starteErsatz(
      t,
      { HERMES_ADRESSE: durchleitung.url, ELEVENLABS_AGENT_ID: AGENT, ELEVENLABS_INIT_WEBHOOK_TOKEN: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN, ...MIT_GEHEIMNIS },
      KURZES_GESPRAECH,
    );
    const telnyxSchluessel = (await (await ersatz.hole("/ersatz/telnyx-schluessel")).text()).trim();
    await mitHermesAufPostgresMitMandanten(t, { env: hermesUmgebung(ersatz.url, telnyxSchluessel), mandanten: [MANDANT] }, async ({ srv, sql, warteBis }) => {
      await sql(ABO_AKTIV_SQL, [MANDANT.id]);
      durchleitung.zeigeAuf(srv.localUrl);
      await srv.hintergrund.anhalten();

      await beginne({ srv, ersatz });
      const ergebnis = await wartendAufMeldung(t, durchleitung, () =>
        warteBis(t, async () => (await sql(ERGEBNIS_SQL, [MANDANT.id])).rows[0], [durchleitung.quelle]),
      );

      assert.deepEqual(ergebnis, { status: "completed", zusammengefasst: true, betrag: true });
      assert.equal(await gespraechsabrufe(ersatz), 0, "Gesprächsabrufe bei ElevenLabs");
      assert.deepEqual((await ersatz.status()).fehlerVonHermes, [], "Meldungen, die Hermes mit einem Serverfehler ablehnte");
    });
  });
