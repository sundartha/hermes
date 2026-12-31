import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { mandantenAbruf, mitHermesAufPostgresMitMandanten, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { ELEVENLABS_MELDUNGEN_GEHEIMNIS, ERSATZ_ZUGANG_FALSCH, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { BASE_ENV, EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
import { antworteMit, starteDurchleitung, starteEmpfaenger, starteErsatz, telnyxSignaturGueltig, ZUGANGS_KOPF } from "./ersatz-starten.js";
import { geschriebeneZeilen, protokolliereTranskript, transkriptGeschlossen } from "../anrufe/transkript-protokoll.js";

const ZEITGRENZE_MS = 60_000;
const ANRUF_ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_VERBOTEN = 403;
const EINGEHEND_PFAD = "/ersatz/eingehend";
const EINGANG_PFAD = "/voice/incoming";
const EL_BEIN_PFAD = "/voice/el-bein";
const STATUS_PFAD = "/voice/status";
const RUECKFALL_PFAD = "/voice/el-rueckfall";
const UMLEITUNG_PFAD = "/voice/umleitung";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const GESPRAECHE_PFAD = "/v1/convai/conversations";
const SCHLUESSEL_PFAD = "/ersatz/telnyx-schluessel";
const TEXML_KONTO = "acct_ersatz";
const AGENT_ID = "agent_ersatz_eingehend";
const ANRUFER = "+4915112340781";
const MANDANTEN_NUMMER = "+4930555000305";
const BINDUNGS_TOKEN = "bindung-eingehend/1";
const OEFFENTLICHE_ADRESSE = "https://hermes-oeffentlich.example";
const KURZES_GESPRAECH_MS = 300;
const LAUFENDES_GESPRAECH_MS = 600_000;
const GESPRAECH_MS = 1000;
const ERGEBNIS_ABFRAGE_MS = "200";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const ABGELEHNT = new Set([HTTP_NICHT_BERECHTIGT, HTTP_VERBOTEN]);

const XML_KOPF = '<?xml version="1.0" encoding="UTF-8"?>';
const sipAdresse = (token) => `sip:${MANDANTEN_NUMMER}@sip.rtc.elevenlabs.io:5060;transport=tcp?X-Hermes-Call-Binding=${encodeURIComponent(token)}`;

const dialTexml = (callId) =>
  `${XML_KOPF}<Response><Dial answerOnBridge="true" callerId="${MANDANTEN_NUMMER}" timeout="20" timeLimit="600">` +
  `<Sip username="iel-sip" password="iel-passwort" statusCallback="${OEFFENTLICHE_ADRESSE}${EL_BEIN_PFAD}?callId=${callId}&amp;versuch=1" statusCallbackEvent="answered">` +
  `${sipAdresse(BINDUNGS_TOKEN)}</Sip></Dial>` +
  `<Redirect method="POST">${OEFFENTLICHE_ADRESSE}${RUECKFALL_PFAD}?callId=${callId}&amp;quelle=dial-ende</Redirect></Response>`;

const ohneDialTexml = `${XML_KOPF}<Response><Say voice="Azure.de-DE-KatjaNeural" language="de-DE">Diese Nummer ist nicht vergeben.</Say><Hangup/></Response>`;
const auflegenTexml = `${XML_KOPF}<Response><Hangup/></Response>`;

function antworteTexml(antwort, texml) {
  antwort.writeHead(HTTP_OK, { "content-type": "text/xml" });
  antwort.end(texml);
}

const INIT_ANTWORT = Object.freeze({ type: "conversation_initiation_client_data", dynamic_variables: {} });

async function starteHermesAttrappe(t, { texml = dialTexml, initStatus = HTTP_OK, elBeinStatus = HTTP_OK, vorInitAntwort = async () => {} } = {}) {
  const ziel = { ersatz: null };
  const gespraechBeimEnde = [];
  const gespraechQuelle = new EventEmitter();
  const bindungBeantwortet = Promise.withResolvers();
  const beantworteBindung = async (antwort) => {
    await vorInitAntwort();
    antwort.once("finish", bindungBeantwortet.resolve);
    antworteMit(antwort, initStatus, initStatus === HTTP_OK ? INIT_ANTWORT : {});
  };
  const empfaenger = await starteEmpfaenger(t, async (meldung, antwort) => {
    if (meldung.pfad === EINGANG_PFAD) return antworteTexml(antwort, typeof texml === "function" ? texml(meldung.formular?.CallSid) : texml);
    if (meldung.pfad === EL_BEIN_PFAD) return antworteMit(antwort, elBeinStatus, {});
    if (meldung.pfad === INIT_PFAD) return beantworteBindung(antwort);
    if (meldung.pfad === RUECKFALL_PFAD || meldung.pfad === UMLEITUNG_PFAD) return antworteTexml(antwort, auflegenTexml);
    if (meldung.pfad === STATUS_PFAD && ziel.kennung) {
      gespraechBeimEnde.push(await liesGespraech(ziel.ersatz, ziel.kennung()));
      gespraechQuelle.emit("aenderung", "gespraech");
    }
    return antworteMit(antwort, HTTP_OK, {});
  });
  ziel.kennung = () => {
    const bindung = meldungAn(empfaenger, INIT_PFAD);
    return bindung?.daten?.conversation_id;
  };
  return { empfaenger, ziel, gespraechBeimEnde, gespraechQuelle, bindungBeantwortet: bindungBeantwortet.promise };
}

async function liesGespraech(ersatz, kennung) {
  if (!ersatz || !kennung) return { status: null, transcript: [] };
  const antwort = await ersatz.hole(`${GESPRAECHE_PFAD}/${kennung}`, { headers: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT } });
  return antwort.ok ? antwort.json() : { status: `HTTP ${antwort.status}`, transcript: [] };
}

async function starteMitAttrappe(t, optionen = {}, gespraechMs = KURZES_GESPRAECH_MS) {
  const attrappe = await starteHermesAttrappe(t, optionen);
  const ersatz = await starteErsatz(t, {
    HERMES_ADRESSE: attrappe.empfaenger.url,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: INIT_TOKEN,
  }, { gespraechMs });
  attrappe.ziel.ersatz = ersatz;
  const schluessel = (await (await ersatz.hole(SCHLUESSEL_PFAD)).text()).trim();
  return { ...attrappe, ersatz, schluessel };
}

async function meldeEingehend(ersatz, kopf = ZUGANGS_KOPF) {
  const antwort = await ersatz.hole(EINGEHEND_PFAD, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: JSON.stringify({ from: ANRUFER, to: MANDANTEN_NUMMER }) });
  await antwort.arrayBuffer();
  return antwort.status;
}

const istErfolg = (status) => status >= 200 && status < 300;
const meldungAn = (empfaenger, pfad) => empfaenger.meldungen().find((meldung) => meldung.pfad === pfad);
const stelle = (empfaenger, pfad) => empfaenger.meldungen().findIndex((meldung) => meldung.pfad === pfad);

function warteAufMeldung(t, empfaenger, pfad) {
  return warteBis(t, { quellen: [empfaenger.quelle] }, () => meldungAn(empfaenger, pfad));
}

const istKostenmeldung = (meldung) => meldung.pfad === STATUS_PFAD && meldung.formular?.CallbackSource === "call-cost-events";
const kostenmeldungen = (empfaenger, callSid) => empfaenger.meldungen().filter((meldung) => istKostenmeldung(meldung) && meldung.formular.CallSid === callSid);
const endeMeldungen = (empfaenger) => empfaenger.meldungen().filter((meldung) => meldung.pfad === STATUS_PFAD && !istKostenmeldung(meldung));

function warteAufKosten(t, empfaenger) {
  return warteAufMeldungen(t, empfaenger, { worauf: `Kostenmeldung an ${STATUS_PFAD}`, bedingung: (meldungen) => meldungen.find(istKostenmeldung) });
}

function betraegeVon({ formular }) {
  return Object.fromEntries(Object.entries(formular).filter(([feld]) => feld.startsWith("CallCost")));
}

function erwarteSigniert(schluessel, meldung) {
  assert.ok(telnyxSignaturGueltig(schluessel, meldung), `die Meldung an ${meldung.pfad} traegt eine gueltige Ed25519-Signatur zum Schluessel aus ${SCHLUESSEL_PFAD}`);
}

function erwarteEingang(schluessel, eingang) {
  assert.ok(eingang, `der Ersatz meldet den Anruf an ${EINGANG_PFAD}`);
  erwarteSigniert(schluessel, eingang);
  const formular = eingang.formular ?? {};
  assert.equal(formular.From, ANRUFER, "das Eingangs-Ereignis nennt den Anrufer in From");
  assert.equal(formular.To, MANDANTEN_NUMMER, "das Eingangs-Ereignis nennt die angerufene Mandantennummer in To");
  assert.ok(formular.CallSid, "das Eingangs-Ereignis traegt eine CallSid");
  return formular.CallSid;
}

function erwarteBein(schluessel, bein, callSid) {
  assert.ok(bein, `der Ersatz meldet das angenommene EL-Bein an den Pfad der statusCallback-Adresse ${EL_BEIN_PFAD}`);
  erwarteSigniert(schluessel, bein);
  assert.deepEqual(bein.abfrage, { callId: callSid, versuch: "1" }, "die Abfrage der statusCallback-Adresse kommt mit zurueckgewandelten XML-Zeichen an");
  assert.equal(bein.formular?.CallStatus, "in-progress", "das EL-Bein ist als in-progress gemeldet");
}

function erwarteBindung(bindung) {
  assert.ok(bindung, `der Ersatz bindet das Gespraech ueber ${INIT_PFAD}`);
  assert.equal(bindung.kopf["x-hermes-init-token"], INIT_TOKEN, "die Bindung traegt x-hermes-init-token gleich ELEVENLABS_INIT_WEBHOOK_TOKEN");
  const daten = bindung.daten ?? {};
  assert.equal(daten.sip_headers?.["X-Hermes-Call-Binding"], BINDUNGS_TOKEN, "die Bindung traegt das Token aus der SIP-Adresse");
  assert.equal(daten.called_number, MANDANTEN_NUMMER, "die Bindung nennt die angerufene Mandantennummer als called_number");
  assert.ok(daten.conversation_id, "die Bindung nennt eine conversation_id");
}

function erwarteEnde(schluessel, ende, callSid) {
  erwarteSigniert(schluessel, ende);
  const formular = ende.formular ?? {};
  assert.equal(formular.CallStatus, "completed", `${STATUS_PFAD} meldet CallStatus completed`);
  assert.equal(formular.CallSid, callSid, `${STATUS_PFAD} nennt dieselbe CallSid wie das Eingangs-Ereignis`);
  assert.match(formular.CallDuration ?? "", /^\d+$/, `${STATUS_PFAD} nennt die Dauer in CallDuration`);
}

async function erwarteGespraechDone(t, { gespraechBeimEnde, gespraechQuelle }) {
  const [gespraech] = await warteBis(t, { quellen: [gespraechQuelle] }, () => (gespraechBeimEnde.length > 0 ? [...gespraechBeimEnde] : null));
  assert.equal(gespraech?.status, "done", `als ${STATUS_PFAD} ankommt, ist das Gespraech schon done, gelesen ${JSON.stringify(gespraechBeimEnde)}`);
  assert.ok(gespraech.transcript?.length >= 1, "das beendete Gespraech hat ein Transkript mit mindestens einer Zeile");
}

const pfadeVon = (empfaenger) => JSON.stringify(empfaenger.meldungen().map((meldung) => meldung.pfad));

test("ERSATZ-EINGEHEND-1: POST /ersatz/eingehend meldet signiert an /voice/incoming, nimmt das EL-Bein an, bindet mit dem Token aus der SIP-Adresse und meldet nach dem Gespraech completed an /voice/status", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await starteMitAttrappe(t);
  const { empfaenger, ersatz, schluessel } = lauf;
  assert.ok(istErfolg(await meldeEingehend(ersatz)), `POST ${EINGEHEND_PFAD} mit Zugang antwortet 2xx`);
  const ende = await warteAufMeldung(t, empfaenger, STATUS_PFAD);
  const callSid = erwarteEingang(schluessel, meldungAn(empfaenger, EINGANG_PFAD));
  erwarteBein(schluessel, meldungAn(empfaenger, EL_BEIN_PFAD), callSid);
  erwarteBindung(meldungAn(empfaenger, INIT_PFAD));
  erwarteEnde(schluessel, ende, callSid);
  const reihenfolge = [EINGANG_PFAD, EL_BEIN_PFAD, INIT_PFAD, STATUS_PFAD].map((pfad) => stelle(empfaenger, pfad));
  assert.deepEqual([...reihenfolge].sort((a, b) => a - b), reihenfolge, `die Meldungen kommen in der Folge Eingang, EL-Bein, Bindung, Ende, gesehen ${pfadeVon(empfaenger)}`);
  assert.equal(meldungAn(empfaenger, RUECKFALL_PFAD), undefined, `im Gutfall ruft der Ersatz ${RUECKFALL_PFAD} nicht auf`);
  await erwarteGespraechDone(t, lauf);
});

test("ERSATZ-EINGEHEND-2: lehnt Hermes die Bindung ab, folgt der Ersatz dem Redirect an /voice/el-rueckfall und meldet danach das Ende", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { empfaenger, ersatz, schluessel } = await starteMitAttrappe(t, { initStatus: HTTP_VERBOTEN });
  assert.ok(istErfolg(await meldeEingehend(ersatz)), `POST ${EINGEHEND_PFAD} mit Zugang antwortet 2xx`);
  const ende = await warteAufMeldung(t, empfaenger, STATUS_PFAD);
  const callSid = meldungAn(empfaenger, EINGANG_PFAD).formular?.CallSid;
  const rueckfall = meldungAn(empfaenger, RUECKFALL_PFAD);
  assert.ok(rueckfall, `nach abgelehnter Bindung ruft der Ersatz den Pfad aus <Redirect> ${RUECKFALL_PFAD} auf, gesehen ${JSON.stringify(empfaenger.meldungen().map((meldung) => meldung.pfad))}`);
  erwarteSigniert(schluessel, rueckfall);
  assert.deepEqual(rueckfall.abfrage, { callId: callSid, quelle: "dial-ende" }, "die Abfrage aus <Redirect> kommt mit zurueckgewandelten XML-Zeichen an");
  assert.ok(stelle(empfaenger, RUECKFALL_PFAD) < stelle(empfaenger, STATUS_PFAD), "der Rueckfall kommt vor der Meldung des Endes");
  assert.equal(ende.formular?.CallStatus, "completed");
  assert.equal(ende.formular?.CallSid, callSid);
});

test("ERSATZ-EINGEHEND-3: antwortet Hermes ohne <Dial>, meldet der Ersatz gleich das Ende an /voice/status, ohne EL-Bein und ohne Bindung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { empfaenger, ersatz, schluessel } = await starteMitAttrappe(t, { texml: ohneDialTexml });
  assert.ok(istErfolg(await meldeEingehend(ersatz)), `POST ${EINGEHEND_PFAD} mit Zugang antwortet 2xx`);
  const ende = await warteAufMeldung(t, empfaenger, STATUS_PFAD);
  erwarteSigniert(schluessel, ende);
  assert.equal(ende.formular?.CallStatus, "completed", `ohne <Dial> meldet der Ersatz CallStatus completed an ${STATUS_PFAD}`);
  assert.equal(ende.formular?.CallSid, meldungAn(empfaenger, EINGANG_PFAD).formular?.CallSid);
  await warteAufKosten(t, empfaenger);
  assert.deepEqual(empfaenger.meldungen().map((meldung) => meldung.pfad), [EINGANG_PFAD, STATUS_PFAD, STATUS_PFAD], "ohne <Dial> kommen nur Eingang, Ende und Kosten, kein EL-Bein und keine Bindung");
});

test("ERSATZ-EINGEHEND-4: POST /ersatz/eingehend ohne Bearer oder mit falschem Bearer antwortet 401 und schickt keine Meldung an HERMES_ADRESSE", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { empfaenger, ersatz } = await starteMitAttrappe(t, { texml: ohneDialTexml });
  for (const [fall, kopf] of [["ohne Bearer", {}], ["mit falschem Bearer", { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }]])
    assert.equal(await meldeEingehend(ersatz, kopf), HTTP_NICHT_BERECHTIGT, `POST ${EINGEHEND_PFAD} ${fall} antwortet 401`);
  assert.ok(istErfolg(await meldeEingehend(ersatz)), `POST ${EINGEHEND_PFAD} mit Zugang antwortet 2xx`);
  await warteAufMeldung(t, empfaenger, STATUS_PFAD);
  assert.equal(empfaenger.meldungen().filter((meldung) => meldung.pfad === EINGANG_PFAD).length, 1, "nur der Aufruf mit Zugang hat ein Eingangs-Ereignis an HERMES_ADRESSE ausgeloest");
});

function texmlUpdate(ersatz, callSid, { formular, kopf = ZUGANGS_KOPF }) {
  return ersatz.hole(`/v2/texml/Accounts/${TEXML_KONTO}/Calls/${callSid}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...kopf },
    body: new URLSearchParams(formular).toString(),
  });
}

async function laufenderEingehenderAnruf(t) {
  const lauf = await starteMitAttrappe(t, {}, LAUFENDES_GESPRAECH_MS);
  assert.ok(istErfolg(await meldeEingehend(lauf.ersatz)), `POST ${EINGEHEND_PFAD} mit Zugang antwortet 2xx`);
  const bindung = await warteAufMeldung(t, lauf.empfaenger, INIT_PFAD);
  return { ...lauf, callSid: meldungAn(lauf.empfaenger, EINGANG_PFAD).formular?.CallSid, kennung: bindung.daten?.conversation_id };
}

test("ERSATZ-EINGEHEND-5: das TeXML-Update mit Status completed beendet den laufenden eingehenden Anruf: das Gespraech wird done, danach kommt completed an /voice/status", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await laufenderEingehenderAnruf(t);
  const { empfaenger, ersatz, callSid, kennung, schluessel } = lauf;
  const ohneZugang = await texmlUpdate(ersatz, callSid, { formular: { Status: "completed" }, kopf: {} });
  await ohneZugang.arrayBuffer();
  assert.equal(ohneZugang.status, HTTP_NICHT_BERECHTIGT, "das TeXML-Update ohne Bearer antwortet 401");
  assert.equal((await liesGespraech(ersatz, kennung)).status, "in-progress", "nach dem abgelehnten Update laeuft das Gespraech weiter");
  const antwort = await texmlUpdate(ersatz, callSid, { formular: { Status: "completed" } });
  await antwort.arrayBuffer();
  assert.ok(istErfolg(antwort.status), `das TeXML-Update mit Status completed antwortet mit Zugang 2xx, bekam ${antwort.status}`);
  erwarteEnde(schluessel, await warteAufMeldung(t, empfaenger, STATUS_PFAD), callSid);
  await erwarteGespraechDone(t, lauf);
});

test("ERSATZ-EINGEHEND-6: das TeXML-Update mit Url ruft nur Pfad und Abfrage dieser Adresse an HERMES_ADRESSE auf und meldet danach das Ende", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { empfaenger, ersatz, callSid, schluessel } = await laufenderEingehenderAnruf(t);
  const antwort = await texmlUpdate(ersatz, callSid, { formular: { Url: `${OEFFENTLICHE_ADRESSE}${UMLEITUNG_PFAD}?callId=${callSid}`, Method: "POST" } });
  await antwort.arrayBuffer();
  assert.ok(istErfolg(antwort.status), `das TeXML-Update mit Url antwortet mit Zugang 2xx, bekam ${antwort.status}`);
  const ende = await warteAufMeldung(t, empfaenger, STATUS_PFAD);
  const umleitung = meldungAn(empfaenger, UMLEITUNG_PFAD);
  assert.ok(umleitung, `der Ersatz ruft den Pfad aus Url ${UMLEITUNG_PFAD} an HERMES_ADRESSE auf, gesehen ${JSON.stringify(empfaenger.meldungen().map((meldung) => meldung.pfad))}`);
  erwarteSigniert(schluessel, umleitung);
  assert.deepEqual(umleitung.abfrage, { callId: callSid }, "die Abfrage aus Url kommt unveraendert an");
  assert.ok(stelle(empfaenger, UMLEITUNG_PFAD) < stelle(empfaenger, STATUS_PFAD), "die Umleitung kommt vor der Meldung des Endes");
  assert.equal(ende.formular?.CallStatus, "completed");
  assert.equal(ende.formular?.CallSid, callSid);
});

const MANDANT = Object.freeze({ id: "tenant_ersatz_eingehend", sub: "sub-ersatz-eingehend", e164: MANDANTEN_NUMMER, ...kontingentSaat() });
const ABO_AKTIV_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";
const ANRUF_SQL = "SELECT id, status, summary FROM call WHERE to_e164 = $1";
const ergebnisFertig = (zeile) => zeile && zeile.status !== "active" && (zeile.status !== "completed" || zeile.summary);

const TRANSKRIPT_AUFBEWAHRUNG_TAGE = "30";

const hermesUmgebung = (ersatzUrl, schluessel) => ({
  TELNYX_API_BASE: ersatzUrl,
  TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  ELEVENLABS_API_BASE: ersatzUrl,
  ELEVENLABS_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  ANTHROPIC_BASE_URL: ersatzUrl,
  TELNYX_PUBLIC_KEY: schluessel,
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  ELEVENLABS_AGENT_ID: AGENT_ID,
  ELEVENLABS_RESULT_POLL_MS: ERGEBNIS_ABFRAGE_MS,
  ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS,
  RETENTION_DAYS: TRANSKRIPT_AUFBEWAHRUNG_TAGE,
  MINUTEN_STARTER: BASE_ENV.MINUTEN_STARTER,
  MINUTEN_PRO: BASE_ENV.MINUTEN_PRO,
});

function erwarteAngenommen(meldungen, pfad) {
  const passend = meldungen.filter((eintrag) => eintrag.pfad === pfad);
  assert.ok(passend.length > 0, `der Ersatz hat ${pfad} an Hermes gemeldet, gesehen: ${JSON.stringify(meldungen)}`);
  assert.ok(passend.every((eintrag) => eintrag.status === HTTP_OK), `Hermes hat jede Meldung an ${pfad} mit 200 angenommen: ${JSON.stringify(passend)}`);
}

test("ERSATZ-EINGEHEND-HERMES-1: Hermes nimmt den eingehenden Anruf des Ersatzes an, bindet ihn, und der Anruf endet completed mit Zusammenfassung, das geschriebene Transkript ist danach geloescht", { timeout: ANRUF_ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, {
    HERMES_ADRESSE: durchleitung.url,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: INIT_TOKEN,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS,
  }, { gespraechMs: GESPRAECH_MS });
  const schluessel = (await (await ersatz.hole(SCHLUESSEL_PFAD)).text()).trim();
  const optionen = { env: hermesUmgebung(ersatz.url, schluessel), mandanten: [MANDANT] };
  await mitHermesAufPostgresMitMandanten(t, optionen, async ({ srv, sql, warteBis: warteAufHermes }) => {
    await sql(ABO_AKTIV_SQL, [MANDANT.id, "aktiv"]);
    await protokolliereTranskript(sql);
    durchleitung.zeigeAuf(srv.localUrl);
    assert.ok(istErfolg(await meldeEingehend(ersatz)), `POST ${EINGEHEND_PFAD} mit Zugang antwortet 2xx`);
    const zeile = await warteAufHermes(t, async () => {
      const [stand] = (await sql(ANRUF_SQL, [MANDANTEN_NUMMER])).rows;
      return ergebnisFertig(stand) ? stand : null;
    });
    const gelesen = await mandantenAbruf(srv, MANDANT.sub).hole(`/api/calls/${zeile.id}`);
    assert.equal(gelesen.status, HTTP_OK);
    const anruf = await gelesen.json();
    assert.equal(anruf.status, "completed", `der eingehende Anruf endet completed (Grund: ${anruf.failureReason ?? "keiner"})`);
    assert.ok((await geschriebeneZeilen(sql, zeile.id)).length >= 1, "Hermes hat mindestens eine Zeile des Gespraechs geschrieben");
    await warteAufHermes(t, () => transkriptGeschlossen(sql, zeile.id));
    assert.ok(typeof anruf.summary === "string" && anruf.summary.trim().length > 0, `der Anruf hat eine nicht leere Zusammenfassung, bekam ${JSON.stringify(anruf.summary)}`);
    const meldungen = durchleitung.meldungen();
    assert.deepEqual(meldungen.filter((eintrag) => ABGELEHNT.has(eintrag.status)), [], "Hermes lehnt keine Meldung des Ersatzes mit 401 oder 403 ab");
    for (const pfad of [EINGANG_PFAD, EL_BEIN_PFAD, INIT_PFAD, STATUS_PFAD]) erwarteAngenommen(meldungen, pfad);
  });
});

test("ERSATZ-EINGEHEND-7: lehnt Hermes die Annahme des EL-Beins an /voice/el-bein ab, bindet der Ersatz nicht und meldet gleich das Ende an /voice/status", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { empfaenger, ersatz, schluessel } = await starteMitAttrappe(t, { elBeinStatus: HTTP_VERBOTEN });
  assert.ok(istErfolg(await meldeEingehend(ersatz)), `POST ${EINGEHEND_PFAD} mit Zugang antwortet 2xx`);
  const ende = await warteAufMeldung(t, empfaenger, STATUS_PFAD);
  erwarteEnde(schluessel, ende, meldungAn(empfaenger, EINGANG_PFAD).formular?.CallSid);
  await warteAufKosten(t, empfaenger);
  assert.deepEqual(empfaenger.meldungen().map((meldung) => meldung.pfad), [EINGANG_PFAD, EL_BEIN_PFAD, STATUS_PFAD, STATUS_PFAD], `nach abgelehnter Annahme des EL-Beins kommt keine Bindung an ${INIT_PFAD} und kein Rueckfall, nur das Ende und die Kosten, gesehen ${pfadeVon(empfaenger)}`);
});

test("ERSATZ-EINGEHEND-8: wird das Gespraech per DELETE beendet, waehrend Hermes die Bindung noch beantwortet und dann ablehnt, ruft der Ersatz nach completed /voice/el-rueckfall nicht mehr auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const freigabe = Promise.withResolvers();
  const texml = (sid) => (sid === meldungAn(lauf.empfaenger, EINGANG_PFAD).formular?.CallSid ? dialTexml(sid) : ohneDialTexml);
  const lauf = await starteMitAttrappe(t, { texml, initStatus: HTTP_VERBOTEN, vorInitAntwort: () => freigabe.promise }, LAUFENDES_GESPRAECH_MS);
  const { empfaenger, ersatz, schluessel } = lauf;
  assert.ok(istErfolg(await meldeEingehend(ersatz)), `POST ${EINGEHEND_PFAD} mit Zugang antwortet 2xx`);
  const bindung = await warteAufMeldung(t, empfaenger, INIT_PFAD);
  const callSid = meldungAn(empfaenger, EINGANG_PFAD).formular?.CallSid;
  const beendet = await ersatz.hole(`${GESPRAECHE_PFAD}/${bindung.daten?.conversation_id}`, { method: "DELETE", headers: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT } });
  await beendet.arrayBuffer();
  assert.ok(istErfolg(beendet.status), `DELETE des Gespraechs waehrend der offenen Bindung antwortet mit Zugang 2xx, bekam ${beendet.status}`);
  erwarteEnde(schluessel, await warteAufMeldung(t, empfaenger, STATUS_PFAD), callSid);
  freigabe.resolve();
  await lauf.bindungBeantwortet;
  assert.ok(istErfolg(await meldeEingehend(ersatz)), `ein zweiter POST ${EINGEHEND_PFAD} als Marker nach der abgelehnten Bindung antwortet 2xx`);
  await warteAufMeldungen(t, empfaenger, {
    worauf: "Ende beider Anrufe und Kosten des ersten",
    bedingung: () => endeMeldungen(empfaenger).length === 2 && kostenmeldungen(empfaenger, callSid).length > 0,
  });
  const ersterAnruf = empfaenger.meldungen().filter((meldung) => meldung.formular?.CallSid === callSid || meldung.pfad === INIT_PFAD || meldung.abfrage?.callId === callSid);
  assert.deepEqual(ersterAnruf.map((meldung) => meldung.pfad), [EINGANG_PFAD, EL_BEIN_PFAD, INIT_PFAD, STATUS_PFAD, STATUS_PFAD], `nach completed kommen nur noch die Kosten, und der Ersatz folgt dem <Redirect> an ${RUECKFALL_PFAD} nicht mehr, gesehen ${pfadeVon(empfaenger)}`);
  assert.equal(meldungAn(empfaenger, RUECKFALL_PFAD), undefined, `nach completed ruft der Ersatz ${RUECKFALL_PFAD} nicht auf, gesehen ${pfadeVon(empfaenger)}`);
});

test("ERSATZ-EINGEHEND-9: nach dem Ende eines eingehenden Gespraechs meldet der Ersatz wie Telnyx genau einmal die Kosten beider Leitungen in einem Formular an /voice/status", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { empfaenger, ersatz, callSid, schluessel } = await laufenderEingehenderAnruf(t);
  const beendet = await texmlUpdate(ersatz, callSid, { formular: { Status: "completed" } });
  await beendet.arrayBuffer();
  await warteAufKosten(t, empfaenger);
  assert.ok(istErfolg(await meldeEingehend(ersatz)), "ein zweiter eingehender Anruf als Marker antwortet 2xx");
  await warteBis(t, { quellen: [empfaenger.quelle] }, () => empfaenger.meldungen().filter((meldung) => meldung.pfad === INIT_PFAD).length === 2);

  const kosten = kostenmeldungen(empfaenger, callSid);
  assert.equal(kosten.length, 1, "genau eine Kostenmeldung je Anruf");
  const [meldung] = kosten;
  erwarteSigniert(schluessel, meldung);
  assert.equal(meldung.formular.CallStatus, "completed", "die Kostenmeldung nennt CallStatus completed");
  const betraege = betraegeVon(meldung);
  assert.equal(betraege[`CallCost[${callSid}]`], "0.0052", "die Leitung des Anrufers steht unter ihrer CallSid");
  assert.deepEqual(Object.values(betraege).sort(), ["0.0014", "0.0052"], `je Leitung ein Betrag, bekam ${JSON.stringify(betraege)}`);
  for (const feld of Object.keys(betraege)) assert.match(feld, /^CallCost\[.+\]$/, "jeder Betrag nennt die Kennung seiner Leitung");
  const [ende, danach] = empfaenger.meldungen().filter(({ pfad, formular }) => pfad === STATUS_PFAD && formular.CallSid === callSid);
  assert.deepEqual([ende, danach].map(({ formular }) => formular.CallbackSource), ["call-progress-events", "call-cost-events"], "erst das Ende, dann die Kosten");
});

test("ERSATZ-EINGEHEND-10: kommt keine Leitung zu ElevenLabs zustande, meldet der Ersatz nur die Kosten der Leitung des Anrufers", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { empfaenger, ersatz } = await starteMitAttrappe(t, { texml: ohneDialTexml });
  assert.ok(istErfolg(await meldeEingehend(ersatz)), `POST ${EINGEHEND_PFAD} mit Zugang antwortet 2xx`);
  const meldung = await warteAufKosten(t, empfaenger);
  const callSid = meldungAn(empfaenger, EINGANG_PFAD).formular?.CallSid;
  assert.deepEqual(betraegeVon(meldung), { [`CallCost[${callSid}]`]: "0.0052" });
});
