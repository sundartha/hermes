import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_MANDANTEN_TOKEN, ERSATZ_WERKZEUG_TOKEN, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
import { antworteMit, starteEmpfaenger, starteErsatz, telnyxSignaturGueltig, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const AGENT = "agent_ersatz_waehlt";
const VERBINDUNG = "verbindung_ersatz_waehlt";
const VON = "+4930555000305";
const ZIEL = "+4915112340781";
const KURZES_GESPRAECH = Object.freeze({ gespraechMs: 1 });
const LAUFENDES_GESPRAECH = Object.freeze({ gespraechMs: 600_000 });

const nimmAllesAn = (_meldung, antwort) => antworteMit(antwort, 200);

async function starteWelt(t, einstellungen, behandle = nimmAllesAn) {
  const hermes = await starteEmpfaenger(t, behandle);
  const umgebung = { HERMES_ADRESSE: hermes.url, ELEVENLABS_AGENT_ID: AGENT, ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN, TELNYX_SIP_TRUNK_CONNECTION_ID: VERBINDUNG };
  return { t, hermes, ersatz: await starteErsatz(t, umgebung, einstellungen) };
}

async function starteWeltOhneAntwortAufMeldungen(t) {
  const offen = [];
  const welt = await starteWelt(t, LAUFENDES_GESPRAECH, (_meldung, antwort) => offen.push(antwort));
  t.after(() => offen.forEach((antwort) => antwort.destroy()));
  return welt;
}

async function sende({ ersatz }, weg, koerper) {
  const [methode, pfad] = weg.split(" ");
  const antwort = await ersatz.hole(pfad, {
    method: methode,
    headers: { "content-type": "application/json", "xi-api-key": ERSATZ_ZUGANG_TESTWERT, ...ZUGANGS_KOPF },
    body: koerper && JSON.stringify(koerper),
  });
  return { status: antwort.status, koerper: await antwort.json() };
}

async function erteileAuftrag(welt) {
  const nummer = await sende(welt, "POST /v1/convai/phone-numbers", { phone_number: VON, label: "Ersatz", provider: "sip_trunk", agent_id: AGENT });
  return sende(welt, "POST /v1/convai/sip-trunk/outbound-call", {
    agent_id: AGENT,
    agent_phone_number_id: nummer.koerper.phone_number_id,
    to_number: ZIEL,
    async: true,
    conversation_initiation_client_data: { dynamic_variables: { tenant_token: ERSATZ_MANDANTEN_TOKEN } },
  });
}

async function beginneAnruf(welt) {
  const { status, koerper } = await erteileAuftrag(welt);
  assert.equal(status, 200, `der Ersatz-Server nimmt den Anrufauftrag an, bekam: ${JSON.stringify(koerper)}`);
  return koerper.conversation_id;
}

const leitungsmeldungen = ({ hermes }) => hermes.meldungen().filter(({ ereignis }) => ereignis);
const ereignisseVon = (welt) => leitungsmeldungen(welt).map(({ ereignis }) => ereignis);

async function schluesselVon(ersatz) {
  const antwort = await ersatz.hole("/ersatz/telnyx-schluessel");
  return (await antwort.text()).trim();
}

async function warteAuf(welt, ereignis) {
  await warteAufMeldungen(welt.t, welt.hermes, { worauf: ereignis, bedingung: () => ereignisseVon(welt).includes(ereignis) });
  return leitungsmeldungen(welt).find((meldung) => meldung.ereignis === ereignis);
}

async function fuehreGespraech(welt) {
  const gespraech = await beginneAnruf(welt);
  const { bein: leitung } = await warteAuf(welt, "call.answered");
  return { gespraech, leitung };
}

const legeAuf = (welt, leitung) => sende(welt, `POST /v2/calls/${leitung}/actions/hangup`, {});

async function gespraechsstand(welt, gespraech) {
  const { status, koerper } = await sende(welt, `GET /v1/convai/conversations/${gespraech}`);
  return { antwort: status, stand: koerper.status };
}

test("Gibt Hermes ElevenLabs einen Anruf in Auftrag, meldet der Ersatz-Server wie Telnyx Wahl, Abheben, Auflegen und Kosten derselben Leitung in dieser Reihenfolge", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, KURZES_GESPRAECH);

  await beginneAnruf(welt);
  await warteAuf(welt, "call.cost");

  assert.deepEqual(ereignisseVon(welt), ["call.initiated", "call.answered", "call.hangup", "call.cost"]);
  assert.equal(new Set(leitungsmeldungen(welt).map(({ bein }) => bein)).size, 1, "alle Meldungen nennen dieselbe call_control_id");
});

test("Wählt ElevenLabs, nennen die Meldungen des Ersatz-Servers Verbindung und Nummern, nur die Kostenmeldung hat keine Nummern", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, KURZES_GESPRAECH);

  await beginneAnruf(welt);
  await warteAuf(welt, "call.cost");

  const angaben = leitungsmeldungen(welt).map(({ ereignis, daten }) => {
    const { connection_id: verbindung, from: von, to: an } = daten.data.payload;
    return { ereignis, verbindung, von, an };
  });
  assert.deepEqual(angaben, [
    { ereignis: "call.initiated", verbindung: VERBINDUNG, von: VON, an: ZIEL },
    { ereignis: "call.answered", verbindung: VERBINDUNG, von: VON, an: ZIEL },
    { ereignis: "call.hangup", verbindung: VERBINDUNG, von: VON, an: ZIEL },
    { ereignis: "call.cost", verbindung: VERBINDUNG, von: undefined, an: undefined },
  ]);
});

test("Wählt ElevenLabs, kommt jede Meldung gültig signiert an /voice/vorspann an, ohne callId", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, KURZES_GESPRAECH);
  const schluessel = await schluesselVon(welt.ersatz);

  await beginneAnruf(welt);
  await warteAuf(welt, "call.cost");

  const zustellungen = leitungsmeldungen(welt).map((meldung) => ({ pfad: meldung.pfad, abfrage: meldung.abfrage, signiert: telnyxSignaturGueltig(schluessel, meldung) }));
  assert.deepEqual(zustellungen, Array(4).fill({ pfad: "/voice/vorspann", abfrage: {}, signiert: true }));
});

test("Der Ersatz-Server nennt die Gesprächskennung sofort, auch wenn Hermes die erste Meldung noch nicht beantwortet hat", ZEITGRENZE, async (t) => {
  const welt = await starteWeltOhneAntwortAufMeldungen(t);

  const { status, koerper } = await erteileAuftrag(welt);

  assert.equal(status, 200, JSON.stringify(koerper));
  assert.match(String(koerper.conversation_id), /^conv_/);
});

test("Nennt der Ersatz-Server eine Gesprächskennung, ist das Gespräch sofort abrufbar, auch wenn Hermes die Wahl noch nicht beantwortet hat", ZEITGRENZE, async (t) => {
  const welt = await starteWeltOhneAntwortAufMeldungen(t);

  const gespraech = await beginneAnruf(welt);

  assert.deepEqual(await gespraechsstand(welt, gespraech), { antwort: 200, stand: "in-progress" });
});

test("Legt Hermes die Leitung auf, ist das Gespräch auch bei ElevenLabs beendet, und das Auflegen wird gemeldet", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, LAUFENDES_GESPRAECH);
  const { gespraech, leitung } = await fuehreGespraech(welt);
  assert.deepEqual(await gespraechsstand(welt, gespraech), { antwort: 200, stand: "in-progress" }, "vor dem Auflegen");

  assert.equal((await legeAuf(welt, leitung)).status, 200);

  assert.equal((await warteAuf(welt, "call.hangup")).bein, leitung);
  assert.deepEqual(await gespraechsstand(welt, gespraech), { antwort: 200, stand: "done" }, "nach dem Auflegen");
});

test("Legt Hermes die Leitung auf, bevor es die Wahl beantwortet hat, ist das Gespräch bei ElevenLabs beendet und nicht unbekannt", ZEITGRENZE, async (t) => {
  const welt = await starteWeltOhneAntwortAufMeldungen(t);
  const gespraech = await beginneAnruf(welt);
  const { bein: leitung } = await warteAuf(welt, "call.initiated");

  assert.equal((await legeAuf(welt, leitung)).status, 200);

  assert.deepEqual(await gespraechsstand(welt, gespraech), { antwort: 200, stand: "done" });
});

test("Legt Hermes eine schon beendete Leitung noch einmal auf, antwortet der Ersatz-Server wie Telnyx mit 422 und 90018", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, LAUFENDES_GESPRAECH);
  const { leitung } = await fuehreGespraech(welt);
  await legeAuf(welt, leitung);

  const { status, koerper } = await legeAuf(welt, leitung);

  assert.deepEqual({ status, code: koerper.errors?.[0]?.code }, { status: 422, code: "90018" });
});

test("Fragt Hermes nach einer von ElevenLabs gewählten Leitung, lebt sie während des Gesprächs und nach dem Auflegen nicht mehr", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, LAUFENDES_GESPRAECH);
  const { leitung } = await fuehreGespraech(welt);
  const lebt = async () => (await sende(welt, `GET /v2/calls/${leitung}`)).koerper.data?.is_alive;

  const imGespraech = await lebt();
  await legeAuf(welt, leitung);

  assert.deepEqual({ imGespraech, danach: await lebt() }, { imGespraech: true, danach: false });
});

test("Meldet der Lasttreiber vorher die Dauer des Gesprächs, endet es nach dieser Dauer, auch wenn ElevenLabs wählt", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, LAUFENDES_GESPRAECH);
  assert.equal((await sende(welt, "POST /ersatz/gespraechsdauer", { nummer: ZIEL, dauerMs: 1 })).status, 200);

  await beginneAnruf(welt);

  await warteAuf(welt, "call.hangup");
});

test("Wählt ElevenLabs, stellt der Ersatz-Server seine Rückfrage mit dem Mandanten-Token aus dem Auftrag", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, { ...KURZES_GESPRAECH, rueckfrageAnteil: 100 });

  const gespraech = await beginneAnruf(welt);
  await warteAuf(welt, "call.hangup");

  const rueckfragen = welt.hermes.meldungen().filter(({ pfad }) => pfad === "/webhooks/elevenlabs/consult");
  assert.deepEqual(
    rueckfragen.map(({ kopf, daten }) => ({ zugang: kopf["x-hermes-tool-token"], gespraech: daten.conversation_id, mandant: daten.tenant_token })),
    [{ zugang: ERSATZ_WERKZEUG_TOKEN, gespraech, mandant: ERSATZ_MANDANTEN_TOKEN }],
  );
});

const lehntErstesAuflegenAb = (ablehnen) => {
  let abgelehnt = false;
  return (meldung, antwort) => {
    if (meldung.ereignis !== "call.hangup" || abgelehnt) return antworteMit(antwort, 200);
    abgelehnt = true;
    return ablehnen(antwort);
  };
};

for (const [fall, ablehnen] of [
  ["antwortet Hermes auf das Auflegen mit 500", (antwort) => antworteMit(antwort, 500)],
  ["antwortet Render während eines Neustarts auf das Auflegen mit 502", (antwort) => antworteMit(antwort, 502)],
  ["bricht die Verbindung beim Melden des Auflegens ab", (antwort) => antwort.destroy()],
]) {
  test(`Wählt ElevenLabs und ${fall}, meldet der Ersatz-Server dasselbe Auflegen wie Telnyx noch einmal, und danach die Kosten`, ZEITGRENZE, async (t) => {
    const welt = await starteWelt(t, KURZES_GESPRAECH, lehntErstesAuflegenAb(ablehnen));

    await beginneAnruf(welt);
    await warteAuf(welt, "call.cost");

    assert.deepEqual(ereignisseVon(welt), ["call.initiated", "call.answered", "call.hangup", "call.hangup", "call.cost"]);
    const kennungen = leitungsmeldungen(welt).filter(({ ereignis }) => ereignis === "call.hangup").map(({ daten }) => daten.data.id);
    assert.equal(kennungen[1], kennungen[0], "die Wiederholung trägt die Kennung der ersten Meldung");
  });
}

test("Nimmt Hermes das Auflegen nie an, meldet der Ersatz-Server die Kosten der Leitung trotzdem", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, KURZES_GESPRAECH, (meldung, antwort) => (meldung.ereignis === "call.hangup" ? antwort.destroy() : antworteMit(antwort, 200)));

  await beginneAnruf(welt);

  assert.equal((await warteAuf(welt, "call.cost")).ereignis, "call.cost");
});
