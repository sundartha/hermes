import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteBis } from "../pg-helpers.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
import {
  antworteMit,
  starteEmpfaenger,
  starteErsatz,
  telnyxSignaturGueltig,
  waehleAngerufenen,
  waehleElBein,
  ZUGANGS_KOPF,
} from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const HTTP_NICHT_VERFUEGBAR = 503;
const LAUFENDES_GESPRAECH_MS = 600_000;
const ZUSTELLUNGEN_HOECHSTENS = 4;
const SEKUNDE_MS = 1000;
const AGENT_ID = "agent_ersatz_erneute_zustellung";
const VON = "+4930555000306";
const ZIEL = "+4915112340783";
const BINDUNGS_TOKEN = "bindung-ersatz-erneute-zustellung";
const EINGANG_PFAD = "/voice/incoming";
const STATUS_PFAD = "/voice/status";
const TEXML_AUFLEGEN = "<Response><Hangup/></Response>";

const angerufener = (callId) => `cc_callee_${callId}`;
const elevenLabs = (callId) => `cc_el_${callId}`;

const anrufImFormular = (quelle, { pfad, formular }) =>
  pfad === STATUS_PFAD && formular.CallbackSource === quelle ? formular.CallSid : null;

function anrufDesEndes(meldung) {
  if (meldung.ereignis === "call.hangup") return meldung.bein;
  return anrufImFormular("call-progress-events", meldung);
}

function anrufDerKosten(meldung) {
  if (meldung.ereignis === "call.cost") return meldung.bein;
  return anrufImFormular("call-cost-events", meldung);
}

async function starteWelt(t, lehntAb, anrufVon = anrufDesEndes) {
  const zustellungen = [];
  const hermes = await starteEmpfaenger(t, (meldung, antwort) => {
    if (meldung.pfad === EINGANG_PFAD) {
      antwort.writeHead(HTTP_OK, { "content-type": "text/xml" });
      return antwort.end(TEXML_AUFLEGEN);
    }
    const anruf = anrufVon(meldung);
    if (!anruf) return antworteMit(antwort, HTTP_OK);
    const bisher = zustellungen.filter((zustellung) => zustellung.anruf === anruf).length;
    zustellungen.push({ anruf, meldung });
    return antworteMit(antwort, lehntAb(anruf, bisher) ? HTTP_NICHT_VERFUEGBAR : HTTP_OK);
  });
  const ersatz = await starteErsatz(
    t,
    { HERMES_ADRESSE: hermes.url, ELEVENLABS_AGENT_ID: AGENT_ID },
    { gespraechMs: LAUFENDES_GESPRAECH_MS },
  );
  return { t, hermes, ersatz, zustellungen };
}

const zustellungenVon = ({ zustellungen }, anruf) =>
  zustellungen.filter((zustellung) => zustellung.anruf === anruf);
const warteAufZustellungen = (welt, anruf, anzahl) =>
  warteAufMeldungen(welt.t, welt.hermes, {
    worauf: `${anzahl} Zustellungen für ${anruf}`,
    bedingung: () => zustellungenVon(welt, anruf).length >= anzahl,
  });
const warteAufAbheben = ({ t, hermes }, kennung) =>
  warteBis(t, { quellen: [hermes.quelle] }, () =>
    hermes.meldungen().some(({ ereignis, bein }) => ereignis === "call.answered" && bein === kennung),
  );

async function sendeMitErfolg(ersatz, pfad, optionen) {
  const antwort = await ersatz.hole(pfad, { method: "POST", headers: ZUGANGS_KOPF, ...optionen });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `${pfad} antwortet 200, bekam ${text}`);
  return JSON.parse(text);
}

let anrufZaehler = 0;

async function beendeAusgehenden(welt) {
  anrufZaehler += 1;
  const callId = `zustellung-${anrufZaehler}`;
  await waehleAngerufenen(welt.ersatz, { callId, von: VON, ziel: ZIEL });
  await warteAufAbheben(welt, angerufener(callId));
  await sendeMitErfolg(welt.ersatz, `/v2/calls/${angerufener(callId)}/actions/hangup`, { body: "{}" });
  return angerufener(callId);
}

async function beendeEingehenden({ ersatz }) {
  const body = JSON.stringify({ from: ZIEL, to: VON });
  const { data } = await sendeMitErfolg(ersatz, "/ersatz/eingehend", { body });
  return data.call_sid;
}

const endeDerLeitung = (kennung) => ({
  pfad: `/v2/calls/${kennung}`,
  lies: ({ data }) => data.end_time,
});
const endeDesTexmlAnrufs = (sid) => ({
  pfad: `/v2/texml/Accounts/acct_ersatz_zustellung/Calls/${sid}`,
  lies: ({ end_time: ende }) => ende,
});

async function fragEnde({ ersatz }, { pfad, lies }) {
  return Date.parse(lies(await sendeMitErfolg(ersatz, pfad, { method: "GET" })));
}

const zeitstempelMs = ({ meldung }) => Number(meldung.kopf["telnyx-timestamp"]) * SEKUNDE_MS;

async function oeffentlicherSchluessel({ ersatz }) {
  const antwort = await ersatz.hole("/ersatz/telnyx-schluessel");
  return (await antwort.text()).trim();
}

async function endeZustellenUndWarten(welt, beende, anzahl) {
  const anruf = await beende(welt);
  await warteAufZustellungen(welt, anruf, anzahl);
  return anruf;
}

async function warteBisEineWeitereZustellungDaWaere(welt, beende, anzahl) {
  await endeZustellenUndWarten(welt, beende, anzahl);
  await endeZustellenUndWarten(welt, beende, anzahl);
}

const MELDUNGEN = Object.freeze([
  { name: "call.hangup", beende: beendeAusgehenden, abfrage: endeDerLeitung },
  { name: `den Endstatus an ${STATUS_PFAD}`, beende: beendeEingehenden, abfrage: endeDesTexmlAnrufs },
]);

const ERNEUT_ZUGESTELLT = Object.freeze([
  ...MELDUNGEN.map(({ name, beende }) => ({ name, beende, anrufVon: anrufDesEndes })),
  { name: "die Kosten einer ausgehenden Leitung (call.cost)", beende: beendeAusgehenden, anrufVon: anrufDerKosten },
  { name: `die Kosten eines eingehenden Anrufs an ${STATUS_PFAD}`, beende: beendeEingehenden, anrufVon: anrufDerKosten },
]);

for (const { name, beende, anrufVon } of ERNEUT_ZUGESTELLT) {
  test(
    `ERSATZ-ERNEUT-1: lehnt Hermes ${name} einmal mit 503 ab, kommt dieselbe Meldung mit neuem Zeitstempel und neuer Signatur noch einmal und nach der 200 nicht mehr`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const welt = await starteWelt(t, (_anruf, bisher) => bisher === 0, anrufVon);
      const schluessel = await oeffentlicherSchluessel(welt);
      const anruf = await endeZustellenUndWarten(welt, beende, 2);
      await warteBisEineWeitereZustellungDaWaere(welt, beende, 2);

      const alle = zustellungenVon(welt, anruf);
      assert.equal(alle.length, 2, "genau zwei Zustellungen, nach der 200 keine weitere");
      const [erste, zweite] = alle;
      assert.equal(zweite.meldung.roh, erste.meldung.roh, "derselbe Körper Byte für Byte");
      const abstandMs = zeitstempelMs(zweite) - zeitstempelMs(erste);
      assert.ok(abstandMs >= SEKUNDE_MS, `Zeitstempel mindestens 1 s später, waren ${abstandMs} ms`);
      for (const { meldung } of alle)
        assert.ok(telnyxSignaturGueltig(schluessel, meldung), "jede Zustellung ist gültig signiert");
    },
  );
}

for (const { name, beende, abfrage } of MELDUNGEN) {
  test(
    `ERSATZ-ERNEUT-2: lehnt Hermes ${name} immer mit 503 ab, hört der Ersatz nach ${ZUSTELLUNGEN_HOECHSTENS} Zustellungen auf, bleibt erreichbar und nennt als Ende weiter den Moment vor der ersten`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const welt = await starteWelt(t, () => true);
      const anruf = await endeZustellenUndWarten(welt, beende, ZUSTELLUNGEN_HOECHSTENS);
      await warteBisEineWeitereZustellungDaWaere(welt, beende, ZUSTELLUNGEN_HOECHSTENS);
      const alle = zustellungenVon(welt, anruf);
      assert.equal(alle.length, ZUSTELLUNGEN_HOECHSTENS, "danach kommt keine Zustellung mehr");
      const ende = await fragEnde(welt, abfrage(anruf));
      const abweichungMs = Math.abs(ende - zeitstempelMs(alle[0]));
      assert.ok(abweichungMs <= SEKUNDE_MS, `Ende ${abweichungMs} ms neben der ersten Zustellung`);
    },
  );
}

for (const [name, abgelehnt, andere] of [
  ["zu ElevenLabs", elevenLabs("a"), angerufener("a")],
  ["zum Angerufenen", angerufener("a"), elevenLabs("a")],
]) {
  test(
    `ERSATZ-ERNEUT-3: endet das Gespräch bei ElevenLabs und lehnt Hermes das call.hangup der Leitung ${name} dauernd ab, kommt das der anderen trotzdem vor der ersten Wiederholung`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const welt = await starteWelt(t, (anruf) => anruf === abgelehnt);
      await waehleAngerufenen(welt.ersatz, { callId: "a", von: VON, ziel: ZIEL });
      await waehleElBein(welt.ersatz, { callId: "a", von: VON, agentId: AGENT_ID, token: BINDUNGS_TOKEN });
      await warteAufAbheben(welt, elevenLabs("a"));
      await sendeMitErfolg(welt.ersatz, "/v1/convai/conversations/conv_a", {
        method: "DELETE",
        headers: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT },
      });
      await warteAufZustellungen(welt, abgelehnt, 2);
      const folge = welt.zustellungen.map(({ anruf }) => anruf);
      assert.deepEqual(
        folge.slice(0, 2).sort(),
        [abgelehnt, andere].sort(),
        `erst je eine Meldung für beide Leitungen, dann die Wiederholung, war ${folge.join(", ")}`,
      );
    },
  );
}
