import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { lesenDesAnrufs, speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { ENDE_SQL, VERBUNDEN_SQL, VORSPANN_ZUSTAND_SQL, calleeVon, elVon, gespraechVon, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const RUHIGER_TAKT_MS = 600_000;
const ERGEBNIS_SOFORT_LESEN_MS = 1;
const HOECHSTENS_ZUGRIFFE = 15;
const BETREIBER = seedCall().tenantId;

const umgebung = {};
const elevenLabs = { haelt: null, abgerufen: new Set() };

before(async () => {
  umgebung.attrappe = await starteTelnyxUndElevenLabs({
    gespraech: async (_stand, kennung) => {
      elevenLabs.abgerufen.add(kennung);
      umgebung.attrappe.ereignisse.emit("aenderung", "gespraech");
      await elevenLabs.haelt?.promise;
      return { status: "processing" };
    },
  });
  umgebung.signer = makeTelnyxSigner();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ...nachfrageUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, kennung: "9011_bestaetigt", taktMs: RUHIGER_TAKT_MS }),
      ERGEBNIS_WARTEZEIT_MS: String(ERGEBNIS_SOFORT_LESEN_MS),
    },
    seed: seedState({ tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] }),
  });
}, START);

after(async () => {
  elevenLabs.haelt?.resolve();
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

let zaehler = 0;

async function laufenderAnruf({ verbunden = true, mitZustand = true } = {}) {
  const id = `call_9011_b${(zaehler += 1)}`;
  const { sql } = umgebung.srv;
  await sql(VERBUNDEN_SQL, [JSON.stringify([{ id, tenant_id: BETREIBER, begonnen: isoVor(95), abgehoben: isoVor(90), verbunden: verbunden ? isoVor(85) : null, dauer: 36_000 }])]);
  if (mitZustand) await sql(VORSPANN_ZUSTAND_SQL, [id, BETREIBER]);
  return id;
}

async function stand(callId) {
  await umgebung.srv.hintergrund.abwarten();
  const { rows } = await umgebung.srv.sql(ENDE_SQL, [callId]);
  const { status, failure_reason: grund, ended_at: ende, buchungen, minuten } = rows[0];
  return { status, grund, ende: ende && new Date(ende).toISOString(), buchungen, minuten };
}

function meldeAufgelegt(callId, leitung = calleeVon(callId), zusatz = {}) {
  const roh = JSON.stringify({ data: { id: `evt-${callId}`, event_type: "call.hangup", ...zusatz, payload: { call_control_id: leitung, hangup_cause: "normal_clearing" } } });
  const zeit = String(nowSeconds() - 120 + (zaehler += 1));
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

const FAELLE = [
  { fall: "verbundenes Gespraech", anruf: {} },
  { fall: "verbundenes Gespraech ohne Vorspann-Zustand", anruf: { mitZustand: false } },
  { fall: "abgehoben, aber noch nicht verbunden", anruf: { verbunden: false } },
  { fall: "nicht verbunden und ohne Vorspann-Zustand", anruf: { verbunden: false, mitZustand: false } },
];

for (const { fall, anruf } of FAELLE)
  test(`9011 K1 (${fall}): laesst sich das Ende nicht speichern, bekommt Telnyx auf call.hangup 503; die naechste Zustellung bekommt 200, und der Anruf endet und bucht genau einmal`, GRENZE, async (t) => {
    const id = await laufenderAnruf(anruf);
    const stoerung = await stoereDatenbank(t, umgebung.srv.sql, speichernDesEndes(id));

    assert.equal((await meldeAufgelegt(id)).status, HTTP_NICHT_ERREICHBAR, "ohne gespeichertes Ende darf Telnyx die Meldung nicht fuer erledigt halten");
    assert.ok((await stoerung.treffer()) >= 1, "Vorbedingung: Hermes hat versucht, das Ende zu speichern");
    assert.equal((await stand(id)).status, "active");
    await stoerung.beheben();

    assert.equal((await meldeAufgelegt(id)).status, HTTP_OK);
    const ende = await stand(id);
    assert.notEqual(ende.status, "active", "nach der 200 ist der Anruf beendet");
    assert.equal(ende.buchungen, 1);

    assert.equal((await meldeAufgelegt(id)).status, HTTP_OK, "eine weitere Zustellung zum beendeten Anruf wird bestaetigt");
    assert.deepEqual(await stand(id), ende, "sie aendert nichts mehr");
  });

async function meldeAufgelegtUndStoereLesen(t, anruf, beimZugriff) {
  const id = await laufenderAnruf(anruf);
  const stoerung = await stoereDatenbank(t, umgebung.srv.sql, { ...lesenDesAnrufs(id), abMal: beimZugriff, hoechstens: 1 });
  const { status: antwort } = await meldeAufgelegt(id);
  const gescheitert = (await stoerung.treffer()) > 0;
  const { status } = await stand(id);
  await stoerung.zurueckziehen();
  const { status: erneuteAntwort } = await meldeAufgelegt(id);
  return { beimZugriff, gescheitert, antwort, status, erneuteAntwort, danach: (await stand(id)).status };
}

async function stoereJedesLesenEinmal(t, anruf) {
  const zustellungen = [];
  do zustellungen.push(await meldeAufgelegtUndStoereLesen(t, anruf, zustellungen.length + 1));
  while (zustellungen.at(-1).gescheitert && zustellungen.length < HOECHSTENS_ZUGRIFFE);
  return zustellungen;
}

for (const { fall, anruf } of FAELLE)
  test(`9011 K2 (${fall}): scheitert waehrend call.hangup irgendein einzelnes Lesen des Anrufs, bekommt Telnyx nur dann 200, wenn der Anruf beendet ist, sonst 503, und die naechste Zustellung beendet ihn`, GRENZE, async (t) => {
    const zustellungen = await stoereJedesLesenEinmal(t, anruf);
    assert.ok(zustellungen.some(({ gescheitert }) => gescheitert), "Vorbedingung: mindestens ein Lesen ist waehrend der Zustellung gescheitert");
    assert.deepEqual(
      zustellungen.filter(({ status, antwort }) => status === "active" && antwort !== HTTP_NICHT_ERREICHBAR),
      [],
      "laeuft der Anruf noch, muss Telnyx erneut zustellen",
    );
    assert.deepEqual(zustellungen.filter(({ antwort }) => ![HTTP_OK, HTTP_NICHT_ERREICHBAR].includes(antwort)), [], "andere Antworten kennt Telnyx hier nicht");
    assert.deepEqual(
      zustellungen.filter(({ erneuteAntwort, danach }) => erneuteAntwort !== HTTP_OK || danach === "active"),
      [],
      "die naechste Zustellung beendet den Anruf",
    );
  });

async function mitHaltendemElevenLabs(callId, arbeit) {
  await umgebung.srv.sql("UPDATE call SET elevenlabs_conversation_id = $2 WHERE id = $1", [callId, gespraechVon(callId)]);
  elevenLabs.haelt = Promise.withResolvers();
  try {
    await arbeit();
  } finally {
    elevenLabs.haelt.resolve();
    elevenLabs.haelt = null;
  }
}

test("9011 K3: haelt ElevenLabs die Antwort auf die Ergebnisabfrage zurueck, bekommt Telnyx trotzdem 200, und das Ende ist dann schon gespeichert", GRENZE, async (t) => {
  const id = await laufenderAnruf();
  await mitHaltendemElevenLabs(id, async () => {
    assert.equal((await meldeAufgelegt(id)).status, HTTP_OK);
    assert.equal((await stand(id)).status, "completed");
    await umgebung.srv.warteBis(t, () => elevenLabs.abgerufen.has(gespraechVon(id)), [umgebung.attrappe.ereignisse]);
  });
});

test("9011 K3: laesst sich das Ende nicht speichern und haelt ElevenLabs die Ergebnisabfrage zurueck, bekommt Telnyx die 503, ohne auf ElevenLabs zu warten", GRENZE, async (t) => {
  const id = await laufenderAnruf();
  const stoerung = await stoereDatenbank(t, umgebung.srv.sql, speichernDesEndes(id));
  await mitHaltendemElevenLabs(id, async () => {
    assert.equal((await meldeAufgelegt(id)).status, HTTP_NICHT_ERREICHBAR);
  });
  await stoerung.beheben();
  assert.equal((await meldeAufgelegt(id)).status, HTTP_OK);
  assert.equal((await stand(id)).status, "completed");
});

test("9011 K4: call.hangup zu einem unbekannten Anruf bekommt 200", GRENZE, async () => {
  assert.equal((await meldeAufgelegt("call_9011_gibt_es_nicht")).status, HTTP_OK);
});

for (const { fall, anruf } of FAELLE)
  test(`9011 K4 (${fall}): call.hangup zu einer fremden Leitung bekommt 200, der Anruf laeuft weiter, und keine seiner Leitungen wird aufgelegt`, GRENZE, async () => {
    const id = await laufenderAnruf(anruf);
    assert.equal((await meldeAufgelegt(id, "cc_fremde_leitung")).status, HTTP_OK);
    assert.equal((await stand(id)).status, "active");
    assert.deepEqual([calleeVon(id), elVon(id)].map(umgebung.attrappe.aufgelegt), [0, 0]);
  });

for (const { fall, anruf } of FAELLE)
  test(`9011 Aufgelegt (${fall}): kommt beim ersten call.hangup nicht einmal das Lesen durch und gelingt erst eine spaetere Zustellung, endet der Anruf mit dem occurred_at der Meldung, und die Zeit dazwischen zahlt der Kunde nicht`, GRENZE, async (t) => {
    const id = await laufenderAnruf(anruf);
    const endeUm = isoVor(40);
    const meldung = [id, calleeVon(id), { occurred_at: endeUm }];
    const stoerung = await stoereDatenbank(t, umgebung.srv.sql, { ...lesenDesAnrufs(id), hoechstens: 1 });
    assert.equal((await meldeAufgelegt(...meldung)).status, HTTP_NICHT_ERREICHBAR);
    await stoerung.beheben();

    assert.equal((await meldeAufgelegt(...meldung)).status, HTTP_OK);
    const ende = await stand(id);
    assert.notEqual(ende.status, "active");
    assert.deepEqual([ende.ende, ende.minuten], [endeUm, 1], "50 s vom Abheben bis zum Auflegen sind eine Minute");
  });

test("9288: call.hangup zu einem laufenden Anruf, an dem die Leitungskennung noch fehlt, bekommt 503; steht sie bei der naechsten Zustellung am Anruf, bekommt Telnyx 200, und der Anruf ist beendet", GRENZE, async () => {
  const id = await laufenderAnruf({ verbunden: false, mitZustand: false });
  await umgebung.srv.sql("UPDATE call SET call_control_id = NULL WHERE id = $1", [id]);

  assert.equal((await meldeAufgelegt(id)).status, HTTP_NICHT_ERREICHBAR, "ohne Kennung ist offen, ob die Leitung zum Anruf gehoert: Telnyx muss erneut zustellen, sonst geht das Ende verloren");
  assert.equal((await stand(id)).status, "active");

  await umgebung.srv.sql("UPDATE call SET call_control_id = $2 WHERE id = $1", [id, calleeVon(id)]);
  assert.equal((await meldeAufgelegt(id)).status, HTTP_OK);
  assert.notEqual((await stand(id)).status, "active", "nach der 200 ist der Anruf beendet");
});
