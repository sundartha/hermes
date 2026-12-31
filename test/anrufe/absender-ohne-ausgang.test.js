import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { nummernEintrag, TRUNK_BENUTZER, vorhandenerAusgang } from "../gemeinsam/el-nummernkonto.js";
import { SIP_PASSWORT_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { kundeSieht, LAEUFT } from "./elevenlabs-meldung-senden.js";
import { EIGENE_KENNUNG, EIGENE_NUMMER, NEUER_WEG, neuerAnfang, neuesZiel, starteHermes } from "./elevenlabs-waehlt-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const OHNE_OUTBOUND_WEG = { TELNYX_SIP_TRUNK_CONNECTION_ID: NEUER_WEG.TELNYX_SIP_TRUNK_CONNECTION_ID };
const ANRUFE_PAUSIEREN_SQL = "INSERT INTO platform_anrufpause (id, an) VALUES (1, true) ON CONFLICT (id) DO UPDATE SET an = true";
const ANRUFE_FREIGEBEN_SQL = "UPDATE platform_anrufpause SET an = false";

const nummerMit = (ausgang) => async () => ({ status: 200, koerper: nummernEintrag(EIGENE_KENNUNG, EIGENE_NUMMER, { outbound_trunk: ausgang }) });
const nummerNichtLesbar = async () => ({ status: 500, koerper: { detail: "Internal Server Error" } });

const starteMitNummer = (t, { env, nummernantwort }) => starteHermes(t, { env, nummernantworten: { [EIGENE_KENNUNG]: nummernantwort } });

let nummernantwortDesFalls;
const gemeinsam = await starteMitNummer(dateiKontext(), { env: NEUER_WEG, nummernantwort: () => nummernantwortDesFalls?.() });

const beauftragt = (anbieter, ziel) => ({
  elevenLabs: anbieter.elevenLabsAuftraege().filter(({ to_number: an }) => an === ziel).length,
  telnyx: anbieter.telnyxWahlen().filter(({ to }) => to === ziel).length,
});
const NIEMAND = { elevenLabs: 0, telnyx: 0 };

const anrufAn = async (srv, ziel) => (await srv.leseSpeicher()).calls.find((call) => call.to === ziel);

async function pruefeNichtGestartet({ srv, anbieter }, { ziel, antwort: { status, koerper }, grund }) {
  assert.deepEqual({ status, fehler: koerper.error, grund: koerper.grund }, { status: 409, fehler: "call_aborted_before_dial", grund });
  const gesehen = await kundeSieht(srv, koerper.callId);
  assert.deepEqual({ status: gesehen.status, grund: gesehen.grund }, { status: "failed", grund: `not-placed:${grund}` });
  assert.deepEqual(beauftragt(anbieter, ziel), NIEMAND);
}

async function anrufWaehrendNummernabfrage(t, ziel) {
  const { srv } = gemeinsam;
  const tor = Promise.withResolvers();
  const gefragt = Promise.withResolvers();
  t.after(() => tor.resolve());
  await srv.hintergrund.abwarten();
  await neuerAnfang(srv);
  nummernantwortDesFalls = () => {
    gefragt.resolve();
    return tor.promise;
  };
  const antwort = starteAnruf(srv, ziel);
  const zuerst = await Promise.race([gefragt.promise.then(() => "nach dem Ausgang gefragt"), antwort.then(() => "Anruf ohne diese Frage gestartet")]);
  assert.equal(zuerst, "nach dem Ausgang gefragt");
  return { antwort, freigeben: () => tor.resolve() };
}

test("Hat die Absendernummer bei ElevenLabs keinen Ausgang, startet der Anruf nicht, und der Kunde erfährt kein_ausgang als Grund", ZEITGRENZE, async () => {
  const ziel = neuesZiel();
  nummernantwortDesFalls = nummerMit(null);

  const antwort = await starteAnruf(gemeinsam.srv, ziel);

  await pruefeNichtGestartet(gemeinsam, { ziel, antwort, grund: "kein_ausgang" });
});

test("Führt der Ausgang der Absendernummer über einen anderen Telnyx-Zugang als den eingetragenen, startet der Anruf nicht, und der Kunde erfährt kein_ausgang als Grund", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const hermes = await starteMitNummer(t, {
    env: { ...NEUER_WEG, TELNYX_SIP_TRUNK_USERNAME: TRUNK_BENUTZER, TELNYX_SIP_TRUNK_PASSWORD: SIP_PASSWORT_BEISPIEL },
    nummernantwort: nummerMit(vorhandenerAusgang({ username: "fremder-zugang" })),
  });

  const antwort = await starteAnruf(hermes.srv, ziel);

  await pruefeNichtGestartet(hermes, { ziel, antwort, grund: "kein_ausgang" });
});

test("Antwortet ElevenLabs auf die Frage nach dem Ausgang mit einem Fehler, startet der Anruf nicht, und der Kunde erfährt ausgang_nicht_lesbar als Grund", ZEITGRENZE, async () => {
  const ziel = neuesZiel();
  nummernantwortDesFalls = nummerNichtLesbar;

  const antwort = await starteAnruf(gemeinsam.srv, ziel);

  await pruefeNichtGestartet(gemeinsam, { ziel, antwort, grund: "ausgang_nicht_lesbar" });
});

test("Antwortet ElevenLabs acht Sekunden lang nicht auf die Frage nach dem Ausgang, startet der Anruf nicht, und der Kunde erfährt ausgang_nicht_lesbar als Grund", ZEITGRENZE, async (t) => {
  const { srv } = gemeinsam;
  const ziel = neuesZiel();
  const { antwort } = await anrufWaehrendNummernabfrage(t, ziel);
  const { id } = await anrufAn(srv, ziel);

  await uhrVorstellen(srv, 7_000);
  assert.deepEqual(await kundeSieht(srv, id), LAEUFT, "nach sieben Sekunden wartet Hermes noch");
  await uhrVorstellen(srv, 1_000);

  await pruefeNichtGestartet(gemeinsam, { ziel, antwort: await antwort, grund: "ausgang_nicht_lesbar" });
});

test("Pausiert der Betreiber alle Anrufe, während Hermes nach dem Ausgang fragt, wird niemand angerufen", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = gemeinsam;
  const ziel = neuesZiel();
  const { antwort, freigeben } = await anrufWaehrendNummernabfrage(t, ziel);
  t.after(() => srv.sql(ANRUFE_FREIGEBEN_SQL));

  await srv.sql(ANRUFE_PAUSIEREN_SQL);
  freigeben();
  await antwort;

  assert.equal((await anrufAn(srv, ziel)).status, "failed");
  assert.deepEqual(beauftragt(anbieter, ziel), NIEMAND);
});

test("Bricht der Kunde den Anruf ab, während Hermes nach dem Ausgang fragt, wird niemand angerufen, und die Antwort nennt den Abbruch", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = gemeinsam;
  const ziel = neuesZiel();
  const { antwort, freigeben } = await anrufWaehrendNummernabfrage(t, ziel);
  const { id } = await anrufAn(srv, ziel);

  const abbruch = await abrufMitFrist(`${srv.localUrl}/api/calls/${id}/cancel`, { method: "POST" });
  assert.equal(abbruch.status, 200, "Antwort auf den Abbruch");
  freigeben();

  const { status, koerper } = await antwort;
  assert.deepEqual({ status, koerper }, { status: 409, koerper: { error: "call_aborted_before_dial", callId: id } });
  assert.equal((await anrufAn(srv, ziel)).status, "cancelled");
  assert.deepEqual(beauftragt(anbieter, ziel), NIEMAND);
});

test("Ist nur ein neuer Telnyx-Zugang ohne Passwort eingetragen, gilt der vorhandene Ausgang weiter, und der Anruf startet", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const { srv, anbieter } = await starteMitNummer(t, {
    env: { ...NEUER_WEG, TELNYX_SIP_TRUNK_USERNAME: "neuer-zugang" },
    nummernantwort: nummerMit(vorhandenerAusgang()),
  });

  assert.equal((await starteAnruf(srv, ziel)).status, 200);

  assert.deepEqual(beauftragt(anbieter, ziel), { elevenLabs: 1, telnyx: 0 });
});

test("Ohne OUTBOUND_WEG wählt Telnyx nach der heutigen Methode, und der Anruf startet auch ohne Ausgang bei ElevenLabs", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const { srv, anbieter } = await starteMitNummer(t, { env: OHNE_OUTBOUND_WEG, nummernantwort: nummerMit(null) });

  assert.equal((await starteAnruf(srv, ziel)).status, 200);

  assert.deepEqual(beauftragt(anbieter, ziel), { elevenLabs: 0, telnyx: 1 });
});

test("Mit FAKE_ORIGINATE startet der erfundene Anruf mit einer erfundenen Gesprächskennung, auch wenn ElevenLabs nicht antworten kann, und niemand wird angerufen", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const { srv, anbieter } = await starteMitNummer(t, {
    env: { ...NEUER_WEG, FAKE_ORIGINATE: "true", SKIP_TWILIO_SIGNATURE_CHECK: "true" },
    nummernantwort: nummerNichtLesbar,
  });

  assert.equal((await starteAnruf(srv, ziel)).status, 200);

  const { status, elevenlabsConversationId } = await anrufAn(srv, ziel);
  assert.equal(status, "active");
  assert.equal(typeof elevenlabsConversationId, "string", `Gesprächskennung am Anruf: ${elevenlabsConversationId}`);
  assert.deepEqual(beauftragt(anbieter, ziel), NIEMAND);
  assert.equal(anbieter.sprachausgaben(), 0, "Sprachausgaben");
});
