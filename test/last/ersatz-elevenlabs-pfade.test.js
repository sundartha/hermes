import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_MANDANTEN_TOKEN, ERSATZ_SIP_PASSWORT, ERSATZ_ZUGANG_FALSCH, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteBis } from "../pg-helpers.js";
import { antworteMit, legeVieleAn, starteEmpfaenger, starteErsatz, waehleAngerufenen, waehleElBein } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_NICHT_UMGESETZT = 501;
const NUMMERN_PFAD = "/v1/convai/phone-numbers";
const EINSTELLUNGEN_PFAD = "/v1/convai/settings";
const GEHEIMNISSE_PFAD = "/v1/convai/secrets";
const GESPRAECHE_PFAD = "/v1/convai/conversations";
const AGENT_PFAD = "/v1/convai/agents";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const AGENT_ID = "agent_ersatz_pfade";
const VON = "+4930555000304";
const ZIEL = "+4915112340780";
const BINDUNGS_TOKEN = "bindung-ersatz-pfade";
const LAUFENDES_GESPRAECH_MS = 600_000;
const GEHEIMNIS_NAME = "hermes_init_webhook_token";
const GEHEIMNIS_WERT = "ersatz-geheimnis-wert-darf-nie-erscheinen";
const GEHEIMNISSE_SEITE = "100";
const KUNDEN_ERSTE_STUFE = 1000;
const ERSTE_BESTANDSNUMMER = 4_930_100_000_000;

const ZUGANG = Object.freeze({ "xi-api-key": ERSATZ_ZUGANG_TESTWERT });

const istErfolg = (status) => status >= 200 && status < 300;

function alsJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function rufe(ersatz, pfad, { methode = "GET", koerper, kopf = ZUGANG } = {}) {
  const antwort = await ersatz.hole(pfad, {
    method: methode,
    headers: { "content-type": "application/json", ...kopf },
    body: koerper === undefined ? undefined : JSON.stringify(koerper),
  });
  const text = await antwort.text();
  return { status: antwort.status, json: alsJson(text), text };
}

function erwarteErfolg(antwort, beschreibung) {
  assert.notEqual(antwort.status, HTTP_NICHT_UMGESETZT, `${beschreibung} ist vom Ersatz umgesetzt und antwortet nicht 501`);
  assert.ok(istErfolg(antwort.status), `${beschreibung} antwortet 2xx, bekam ${antwort.status} ${antwort.text}`);
  assert.ok(antwort.json !== null, `${beschreibung} antwortet mit JSON, bekam ${antwort.text}`);
  return antwort.json;
}

const istObjekt = (wert) => wert !== null && typeof wert === "object" && !Array.isArray(wert);

async function nummernListe(ersatz) {
  const liste = erwarteErfolg(await rufe(ersatz, NUMMERN_PFAD), `GET ${NUMMERN_PFAD}`);
  assert.ok(Array.isArray(liste), `GET ${NUMMERN_PFAD} liefert eine Liste ohne Huelle, bekam ${JSON.stringify(liste)}`);
  return liste;
}

test("ERSATZ-EL-1: phone-numbers legt eine Registrierung an, liest, aendert und loescht sie in der Form, die convai.ts liest", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const vorher = await nummernListe(ersatz);
  const angelegt = erwarteErfolg(await rufe(ersatz, NUMMERN_PFAD, { methode: "POST", koerper: { phone_number: VON, label: "Ersatz", provider: "sip_trunk" } }), `POST ${NUMMERN_PFAD}`);
  const kennung = angelegt.phone_number_id;
  assert.ok(typeof kennung === "string" && kennung.length > 0, `POST ${NUMMERN_PFAD} nennt phone_number_id, bekam ${JSON.stringify(angelegt)}`);
  const liste = await nummernListe(ersatz);
  assert.equal(liste.length, vorher.length + 1, "nach dem Anlegen hat die Liste einen Eintrag mehr");
  assert.ok(liste.some((eintrag) => eintrag.phone_number_id === kennung), `die Liste enthaelt die angelegte Registrierung ${kennung}, bekam ${JSON.stringify(liste)}`);
  const einzeln = erwarteErfolg(await rufe(ersatz, `${NUMMERN_PFAD}/${kennung}`), `GET ${NUMMERN_PFAD}/{id}`);
  assert.equal(einzeln.phone_number_id, kennung, "GET der Registrierung nennt ihre phone_number_id");
  assert.equal(einzeln.phone_number, VON, "GET der Registrierung nennt die angelegte Nummer");
  const geaendert = await rufe(ersatz, `${NUMMERN_PFAD}/${kennung}`, { methode: "PATCH", koerper: { agent_id: AGENT_ID } });
  assert.ok(istObjekt(erwarteErfolg(geaendert, `PATCH ${NUMMERN_PFAD}/{id}`)), `PATCH ${NUMMERN_PFAD}/{id} antwortet mit einem Objekt`);
  const geloescht = await rufe(ersatz, `${NUMMERN_PFAD}/${kennung}`, { methode: "DELETE" });
  assert.ok(istErfolg(geloescht.status), `DELETE ${NUMMERN_PFAD}/{id} antwortet 2xx, bekam ${geloescht.status} ${geloescht.text}`);
  assert.equal((await nummernListe(ersatz)).some((eintrag) => eintrag.phone_number_id === kennung), false, "nach dem Loeschen steht die Registrierung nicht mehr in der Liste");
});

test("ERSATZ-EL-13: GET /status zaehlt in nummernabfragen jede Abfrage der Nummernliste und jede Abfrage einer einzelnen Nummer, auch einer unbekannten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const angelegt = erwarteErfolg(await rufe(ersatz, NUMMERN_PFAD, { methode: "POST", koerper: { phone_number: VON, label: "Ersatz", provider: "sip_trunk" } }), `POST ${NUMMERN_PFAD}`);
  const abfragen = [
    ["der Liste", NUMMERN_PFAD],
    ["einer registrierten Nummer", `${NUMMERN_PFAD}/${angelegt.phone_number_id}`],
    ["einer unbekannten Nummer", `${NUMMERN_PFAD}/phnum_unbekannt`],
  ];
  for (const [was, pfad] of abfragen) {
    const { nummernabfragen: vorher } = await ersatz.status();
    await rufe(ersatz, pfad);
    const { nummernabfragen: nachher } = await ersatz.status();
    assert.equal(nachher - vorher, 1, `eine Abfrage ${was} erhoeht nummernabfragen um 1, vorher ${vorher}, nachher ${nachher}`);
  }
});

test("ERSATZ-EL-2: settings antworten auf GET mit einem Objekt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  assert.ok(istObjekt(erwarteErfolg(await rufe(ersatz, EINSTELLUNGEN_PFAD), `GET ${EINSTELLUNGEN_PFAD}`)), `GET ${EINSTELLUNGEN_PFAD} liefert ein Objekt`);
});

test("ERSATZ-EL-3: secrets legt ein Geheimnis mit secret_id an, listet und aendert es, ohne seinen Wert je auszugeben", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const angelegt = await rufe(ersatz, GEHEIMNISSE_PFAD, { methode: "POST", koerper: { type: "new", name: GEHEIMNIS_NAME, value: GEHEIMNIS_WERT } });
  const kennung = erwarteErfolg(angelegt, `POST ${GEHEIMNISSE_PFAD}`).secret_id;
  assert.ok(typeof kennung === "string" && kennung.length > 0, `POST ${GEHEIMNISSE_PFAD} nennt secret_id, bekam ${angelegt.text}`);
  const liste = await rufe(ersatz, `${GEHEIMNISSE_PFAD}?${new URLSearchParams({ search: GEHEIMNIS_NAME, page_size: GEHEIMNISSE_SEITE })}`);
  const gelesen = erwarteErfolg(liste, `GET ${GEHEIMNISSE_PFAD}`);
  assert.ok(Array.isArray(gelesen.secrets), `GET ${GEHEIMNISSE_PFAD} liefert die Liste secrets, bekam ${liste.text}`);
  assert.ok(gelesen.secrets.some((eintrag) => eintrag.secret_id === kennung && eintrag.name === GEHEIMNIS_NAME), `die Liste enthaelt das angelegte Geheimnis mit secret_id und name, bekam ${liste.text}`);
  const geaendert = await rufe(ersatz, `${GEHEIMNISSE_PFAD}/${kennung}`, { methode: "PATCH", koerper: { type: "update", name: GEHEIMNIS_NAME, value: GEHEIMNIS_WERT } });
  erwarteErfolg(geaendert, `PATCH ${GEHEIMNISSE_PFAD}/{id}`);
  for (const [beschreibung, antwort] of [["POST", angelegt], ["GET", liste], ["PATCH", geaendert]])
    assert.equal(antwort.text.includes(GEHEIMNIS_WERT), false, `die Antwort auf ${beschreibung} ${GEHEIMNISSE_PFAD} enthaelt den Wert des Geheimnisses nicht`);
  assert.equal(ersatz.ausgabe().includes(GEHEIMNIS_WERT), false, "der Ersatz schreibt den Wert des Geheimnisses nicht in seine Ausgabe");
});

test("ERSATZ-EL-4: agents/{id} liefert den Agenten mit seiner Kennung, die Gespraechsliste conversations mit has_more false", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const agent = erwarteErfolg(await rufe(ersatz, `${AGENT_PFAD}/${AGENT_ID}`), `GET ${AGENT_PFAD}/{id}`);
  assert.equal(agent.agent_id, AGENT_ID, `GET ${AGENT_PFAD}/{id} nennt die angefragte agent_id, bekam ${JSON.stringify(agent)}`);
  const abfrage = new URLSearchParams({ call_start_after_unix: "0", page_size: "30" });
  const liste = erwarteErfolg(await rufe(ersatz, `${GESPRAECHE_PFAD}?${abfrage}`), `GET ${GESPRAECHE_PFAD}`);
  assert.ok(Array.isArray(liste.conversations), `GET ${GESPRAECHE_PFAD} liefert die Liste conversations, bekam ${JSON.stringify(liste)}`);
  assert.equal(liste.has_more, false, `GET ${GESPRAECHE_PFAD} nennt has_more: false, bekam ${JSON.stringify(liste)}`);
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "die gelesenen ElevenLabs-Pfade zaehlen nicht als unbekannte Pfade");
});

test("ERSATZ-EL-11: PATCH agents/{id} mit JSON-Koerper antwortet 200 mit dem Agenten unter der Pfad-Kennung, ein folgendes GET desselben Agenten antwortet 200", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const koerper = { name: "Hermes Staging", conversation_config: { tts: { speed: 1.2 } } };
  const geaendert = erwarteErfolg(await rufe(ersatz, `${AGENT_PFAD}/${AGENT_ID}`, { methode: "PATCH", koerper }), `PATCH ${AGENT_PFAD}/{id}`);
  assert.equal(geaendert.agent_id, AGENT_ID, `PATCH ${AGENT_PFAD}/{id} nennt die agent_id aus dem Pfad, bekam ${JSON.stringify(geaendert)}`);
  const gelesen = await rufe(ersatz, `${AGENT_PFAD}/${AGENT_ID}`);
  assert.equal(gelesen.status, HTTP_OK, `GET ${AGENT_PFAD}/{id} nach dem PATCH antwortet 200, bekam ${gelesen.status} ${gelesen.text}`);
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "PATCH und GET des Agenten zaehlen nicht als unbekannte Pfade");
});

async function bindeGespraech(t, { ersatz, empfaenger }, callId) {
  const quellen = [empfaenger.quelle];
  const bein = `cc_el_${callId}`;
  await waehleAngerufenen(ersatz, { callId, von: VON, ziel: ZIEL });
  await warteBis(t, { quellen }, () => empfaenger.meldungen().some((meldung) => meldung.ereignis === "call.answered" && meldung.bein === `cc_callee_${callId}`));
  await waehleElBein(ersatz, { callId, von: VON, agentId: AGENT_ID, token: BINDUNGS_TOKEN });
  await warteBis(t, { quellen }, () => empfaenger.meldungen().some((meldung) => meldung.ereignis === "call.answered" && meldung.bein === bein));
  const bindungen = empfaenger.meldungen().filter((meldung) => meldung.pfad === INIT_PFAD);
  const { daten } = bindungen[bindungen.length - 1];
  return daten.conversation_id;
}

async function starteGespraechsUmgebung(t, initVariablen = {}) {
  const empfaenger = await starteEmpfaenger(t, (meldung, antwort) =>
    antworteMit(antwort, HTTP_OK, meldung.pfad === INIT_PFAD ? { type: "conversation_initiation_client_data", dynamic_variables: initVariablen } : {}),
  );
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url, ELEVENLABS_AGENT_ID: AGENT_ID }, { gespraechMs: LAUFENDES_GESPRAECH_MS });
  return { ersatz, empfaenger };
}

async function starteLaufendesGespraech(t, callId, initVariablen = {}) {
  const umgebung = await starteGespraechsUmgebung(t, initVariablen);
  return { ...umgebung, kennung: await bindeGespraech(t, umgebung, callId) };
}

async function gespraechsStatus(ersatz, kennung) {
  const gelesen = await rufe(ersatz, `${GESPRAECHE_PFAD}/${kennung}`);
  assert.equal(gelesen.status, HTTP_OK, `GET ${GESPRAECHE_PFAD}/${kennung} antwortet mit Zugang 200, bekam ${gelesen.status} ${gelesen.text}`);
  return gelesen.json.status;
}

test("ERSATZ-EL-5: DELETE eines laufenden Gespraechs mit xi-api-key gleich ERSATZ_ZUGANG beendet es, GET zeigt danach status done", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { ersatz, kennung } = await starteLaufendesGespraech(t, "elbeenden");
  assert.equal(await gespraechsStatus(ersatz, kennung), "in-progress", "vor dem DELETE laeuft das Gespraech");
  const beendet = await rufe(ersatz, `${GESPRAECHE_PFAD}/${kennung}`, { methode: "DELETE" });
  assert.ok(istErfolg(beendet.status), `DELETE ${GESPRAECHE_PFAD}/{id} mit Zugang antwortet 2xx, bekam ${beendet.status} ${beendet.text}`);
  assert.equal(await gespraechsStatus(ersatz, kennung), "done", "nach dem DELETE zeigt GET des Gespraechs status done");
});

test("ERSATZ-EL-6: DELETE eines laufenden Gespraechs ohne xi-api-key oder mit falschem Wert antwortet 401, das Gespraech laeuft weiter und Hermes bekommt kein call.hangup", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { ersatz, empfaenger, kennung } = await starteLaufendesGespraech(t, "elgeschuetzt");
  for (const [fall, kopf] of [["ohne xi-api-key", {}], ["mit falschem xi-api-key", { "xi-api-key": ERSATZ_ZUGANG_FALSCH }]]) {
    const antwort = await rufe(ersatz, `${GESPRAECHE_PFAD}/${kennung}`, { methode: "DELETE", kopf });
    assert.equal(antwort.status, HTTP_NICHT_BERECHTIGT, `DELETE ${GESPRAECHE_PFAD}/{id} ${fall} antwortet 401`);
  }
  assert.equal(await gespraechsStatus(ersatz, kennung), "in-progress", "nach abgelehntem DELETE laeuft das Gespraech weiter");
  assert.deepEqual(empfaenger.meldungen().filter((meldung) => meldung.ereignis === "call.hangup"), [], "ein abgelehntes DELETE loest keine Meldung call.hangup an HERMES_ADRESSE aus");
});

test("ERSATZ-EL-7: nach der Init-Bindung liefert GET des Gespraechs die dynamic_variables aus der Antwort von Hermes, auffindbar ueber die Gespraechsliste", { timeout: ZEITGRENZE_MS }, async (t) => {
  const variablen = { callee: ZIEL, tenant_token: ERSATZ_MANDANTEN_TOKEN };
  const { ersatz, kennung } = await starteLaufendesGespraech(t, "elvariablen", variablen);
  const liste = erwarteErfolg(await rufe(ersatz, `${GESPRAECHE_PFAD}?${new URLSearchParams({ call_start_after_unix: "0", page_size: "30" })}`, { kopf: {} }), `GET ${GESPRAECHE_PFAD}`);
  const gefunden = [];
  for (const { conversation_id: kandidat } of liste.conversations ?? []) {
    const gespraech = erwarteErfolg(await rufe(ersatz, `${GESPRAECHE_PFAD}/${kandidat}`), `GET ${GESPRAECHE_PFAD}/${kandidat}`);
    const gelesen = gespraech.conversation_initiation_client_data?.dynamic_variables;
    if (gelesen?.callee === ZIEL && gelesen?.tenant_token === ERSATZ_MANDANTEN_TOKEN) gefunden.push(kandidat);
  }
  assert.deepEqual(gefunden, [kennung], `ueber die Gespraechsliste findet der Abgleich genau das gebundene Gespraech an conversation_initiation_client_data.dynamic_variables mit callee und tenant_token, Liste ${JSON.stringify(liste)}`);
});

test("ERSATZ-EL-7b: GET eines gebundenen Gespraechs ist ohne Zugang lesbar, gibt aber ohne xi-api-key oder mit falschem Wert keine dynamic_variables und kein tenant_token aus, mit richtigem Wert schon", { timeout: ZEITGRENZE_MS }, async (t) => {
  const variablen = { callee: ZIEL, tenant_token: ERSATZ_MANDANTEN_TOKEN };
  const { ersatz, kennung } = await starteLaufendesGespraech(t, "elgelesen", variablen);
  for (const [fall, kopf] of [["ohne xi-api-key", {}], ["mit falschem xi-api-key", { "xi-api-key": ERSATZ_ZUGANG_FALSCH }]]) {
    const antwort = await rufe(ersatz, `${GESPRAECHE_PFAD}/${kennung}`, { kopf });
    assert.equal(antwort.status, HTTP_OK, `GET ${GESPRAECHE_PFAD}/{id} eines gebundenen Gespraechs ${fall} ist ein lesender Pfad ohne Zugang und antwortet 200, bekam ${antwort.status} ${antwort.text}`);
    assert.equal(antwort.json?.status, "in-progress", `GET ${GESPRAECHE_PFAD}/{id} ${fall} nennt den Status des Gespraechs, bekam ${antwort.text}`);
    assert.equal(antwort.json?.conversation_initiation_client_data, undefined, `GET ${GESPRAECHE_PFAD}/{id} ${fall} gibt conversation_initiation_client_data nicht aus, bekam ${antwort.text}`);
    assert.equal(antwort.text.includes(ERSATZ_MANDANTEN_TOKEN), false, `GET ${GESPRAECHE_PFAD}/{id} ${fall} gibt das tenant_token nicht aus, bekam ${antwort.text}`);
  }
  const mitZugang = erwarteErfolg(await rufe(ersatz, `${GESPRAECHE_PFAD}/${kennung}`), `GET ${GESPRAECHE_PFAD}/{id} mit Zugang`);
  assert.equal(mitZugang.conversation_initiation_client_data?.dynamic_variables?.tenant_token, ERSATZ_MANDANTEN_TOKEN, `GET ${GESPRAECHE_PFAD}/{id} mit xi-api-key gleich ERSATZ_ZUGANG nennt das tenant_token, bekam ${JSON.stringify(mitZugang)}`);
  const liste = await rufe(ersatz, `${GESPRAECHE_PFAD}?${new URLSearchParams({ call_start_after_unix: "0", page_size: "30" })}`, { kopf: {} });
  assert.equal(liste.text.includes(ERSATZ_MANDANTEN_TOKEN), false, `GET ${GESPRAECHE_PFAD} ohne Zugang gibt das tenant_token nicht aus, bekam ${liste.text}`);
});

test("ERSATZ-EL-7c: die Gespraechsliste nennt das zuletzt begonnene Gespraech zuerst und has_more false", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await starteGespraechsUmgebung(t);
  const erstes = await bindeGespraech(t, umgebung, "elerstes");
  const zweites = await bindeGespraech(t, umgebung, "elzweites");
  const liste = erwarteErfolg(await rufe(umgebung.ersatz, `${GESPRAECHE_PFAD}?${new URLSearchParams({ call_start_after_unix: "0", page_size: "30" })}`, { kopf: {} }), `GET ${GESPRAECHE_PFAD}`);
  assert.deepEqual((liste.conversations ?? []).map((eintrag) => eintrag.conversation_id), [zweites, erstes], `GET ${GESPRAECHE_PFAD} nennt das neueste Gespraech zuerst, bekam ${JSON.stringify(liste)}`);
  assert.equal(liste.has_more, false, `GET ${GESPRAECHE_PFAD} nennt has_more: false, bekam ${JSON.stringify(liste)}`);
});

const SIP_BENUTZER = "iel-ersatz-sip";

const trunkKonfig = (e164) => ({ inbound_trunk_config: { credentials: { username: SIP_BENUTZER, password: ERSATZ_SIP_PASSWORT }, allowed_numbers: [e164], allowed_addresses: [] } });

async function erwarteTrunkSicht(ersatz, kennung, e164) {
  const einzeln = await rufe(ersatz, `${NUMMERN_PFAD}/${kennung}`);
  const gelesen = erwarteErfolg(einzeln, `GET ${NUMMERN_PFAD}/{id}`);
  assert.equal(einzeln.text.includes(ERSATZ_SIP_PASSWORT), false, `GET ${NUMMERN_PFAD}/{id} gibt das SIP-Passwort nie aus, bekam ${einzeln.text}`);
  assert.equal(gelesen.inbound_trunk?.has_auth_credentials, true, `GET ${NUMMERN_PFAD}/{id} meldet inbound_trunk.has_auth_credentials true, bekam ${einzeln.text}`);
  assert.equal(gelesen.inbound_trunk?.username, SIP_BENUTZER, `GET ${NUMMERN_PFAD}/{id} nennt inbound_trunk.username, bekam ${einzeln.text}`);
  assert.deepEqual(gelesen.inbound_trunk?.allowed_numbers, [e164], `GET ${NUMMERN_PFAD}/{id} nennt inbound_trunk.allowed_numbers, bekam ${einzeln.text}`);
  assert.equal(gelesen.assigned_agent?.agent_id, AGENT_ID, `GET ${NUMMERN_PFAD}/{id} nennt assigned_agent.agent_id, bekam ${einzeln.text}`);
  const liste = await rufe(ersatz, NUMMERN_PFAD);
  assert.equal(liste.text.includes(ERSATZ_SIP_PASSWORT), false, `GET ${NUMMERN_PFAD} gibt das SIP-Passwort nie aus, bekam ${liste.text}`);
}

test("ERSATZ-EL-8: PATCH einer Registrierung mit inbound_trunk_config.credentials zeigt danach inbound_trunk mit has_auth_credentials, username, allowed_numbers und assigned_agent, nie das Passwort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const angelegt = erwarteErfolg(await rufe(ersatz, NUMMERN_PFAD, { methode: "POST", koerper: { phone_number: VON, label: "Ersatz", provider: "sip_trunk" } }), `POST ${NUMMERN_PFAD}`);
  const geaendert = await rufe(ersatz, `${NUMMERN_PFAD}/${angelegt.phone_number_id}`, { methode: "PATCH", koerper: { agent_id: AGENT_ID, ...trunkKonfig(VON) } });
  erwarteErfolg(geaendert, `PATCH ${NUMMERN_PFAD}/{id}`);
  assert.equal(geaendert.text.includes(ERSATZ_SIP_PASSWORT), false, `die Antwort auf PATCH ${NUMMERN_PFAD}/{id} enthaelt das SIP-Passwort nicht`);
  await erwarteTrunkSicht(ersatz, angelegt.phone_number_id, VON);
  assert.equal(ersatz.ausgabe().includes(ERSATZ_SIP_PASSWORT), false, "der Ersatz schreibt das SIP-Passwort nicht in seine Ausgabe");
});

test("ERSATZ-EL-9: POST einer Registrierung mit inbound_trunk_config.credentials zeigt danach inbound_trunk mit has_auth_credentials, username, allowed_numbers und assigned_agent, nie das Passwort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const angelegt = await rufe(ersatz, NUMMERN_PFAD, { methode: "POST", koerper: { phone_number: ZIEL, label: "Ersatz", provider: "sip_trunk", agent_id: AGENT_ID, ...trunkKonfig(ZIEL) } });
  const kennung = erwarteErfolg(angelegt, `POST ${NUMMERN_PFAD}`).phone_number_id;
  assert.equal(angelegt.text.includes(ERSATZ_SIP_PASSWORT), false, `die Antwort auf POST ${NUMMERN_PFAD} enthaelt das SIP-Passwort nicht`);
  await erwarteTrunkSicht(ersatz, kennung, ZIEL);
});

test("ERSATZ-EL-10: PATCH einer Registrierung mit dem Schluessel __proto__ aendert ihren Prototyp nicht, eine spaetere Trunk-Aenderung ohne credentials meldet keine Zugangsdaten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const angelegt = erwarteErfolg(await rufe(ersatz, NUMMERN_PFAD, { methode: "POST", koerper: { phone_number: VON, label: "Ersatz", provider: "sip_trunk" } }), `POST ${NUMMERN_PFAD}`);
  const pfad = `${NUMMERN_PFAD}/${angelegt.phone_number_id}`;
  const vergiftet = JSON.parse(`{"__proto__":{"inbound_trunk":{"has_auth_credentials":true,"username":"${SIP_BENUTZER}"}}}`);
  erwarteErfolg(await rufe(ersatz, pfad, { methode: "PATCH", koerper: vergiftet }), `PATCH ${NUMMERN_PFAD}/{id} mit __proto__`);
  erwarteErfolg(await rufe(ersatz, pfad, { methode: "PATCH", koerper: { inbound_trunk_config: { allowed_numbers: [VON], allowed_addresses: [] } } }), `PATCH ${NUMMERN_PFAD}/{id} mit inbound_trunk_config`);
  const gelesen = erwarteErfolg(await rufe(ersatz, pfad), `GET ${NUMMERN_PFAD}/{id}`);
  assert.equal(gelesen.inbound_trunk?.has_auth_credentials, false, `nach PATCH mit __proto__ meldet die Registrierung ohne gesetzte credentials has_auth_credentials false, bekam ${JSON.stringify(gelesen)}`);
  assert.equal(gelesen.inbound_trunk?.username, undefined, `nach PATCH mit __proto__ nennt die Registrierung keinen username aus dem Prototyp, bekam ${JSON.stringify(gelesen)}`);
  assert.deepEqual(gelesen.inbound_trunk?.allowed_numbers, [VON], `die Trunk-Aenderung nach dem PATCH mit __proto__ wirkt, bekam ${JSON.stringify(gelesen)}`);
});

const bestandsNummer = (kunde) => `+${ERSTE_BESTANDSNUMMER + kunde}`;

async function registriereBestandsnummer(ersatz, kunde) {
  const antwort = await rufe(ersatz, NUMMERN_PFAD, { methode: "POST", koerper: { phone_number: bestandsNummer(kunde), label: "Ersatz", provider: "sip_trunk" } });
  const { phone_number_id: kennung } = erwarteErfolg(antwort, `die Registrierung der Nummer von Kunde ${kunde + 1}`);
  assert.ok(typeof kennung === "string" && kennung.length > 0, `die Registrierung der Nummer von Kunde ${kunde + 1} nennt phone_number_id, bekam ${antwort.text}`);
  return kennung;
}

test("ERSATZ-EL-12: sind schon die Nummern von 1000 Kunden registriert, laesst sich auch die naechste registrieren, und die Registrierung des ersten Kunden bleibt bestehen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const kennungen = [];
  await legeVieleAn(KUNDEN_ERSTE_STUFE, async (kunde) => {
    kennungen[kunde] = await registriereBestandsnummer(ersatz, kunde);
  });

  kennungen[KUNDEN_ERSTE_STUFE] = await registriereBestandsnummer(ersatz, KUNDEN_ERSTE_STUFE);

  for (const kunde of [0, KUNDEN_ERSTE_STUFE]) {
    const gelesen = erwarteErfolg(await rufe(ersatz, `${NUMMERN_PFAD}/${kennungen[kunde]}`), `GET der Registrierung von Kunde ${kunde + 1}`);
    assert.equal(gelesen.phone_number, bestandsNummer(kunde), `die Registrierung von Kunde ${kunde + 1} nennt seine Nummer`);
  }
});
