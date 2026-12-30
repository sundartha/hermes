import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { legeAnruf } from "./el-bein-attrappe.js";
import { adminAdresse } from "./hermes-mit-postgres.js";
import { calleeVon, fehler, nachfrageUmgebung, starteTelnyxUndElevenLabs, texmlStatus } from "./leitung-nachfrage-attrappe.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const TAKT_MS = 15_000;
const ANDERER_KUNDE = "t_anderer_kunde";
const NUR_EIN_PLATZ = { TELNYX_PLAETZE: "1", TELNYX_PLAETZE_RESERVE: "0" };

const beendeterAnruf = (id, tenantId) =>
  seedCall({ id, tenantId, provider: "telnyx", status: "failed", failureReason: "network", startedAt: isoVor(120), endedAt: isoVor(60), billedAt: isoVor(60) });

const laufenderEingehenderAnruf = (id, sid) =>
  seedCall({ id, provider: "telnyx", direction: "inbound", status: "active", twilioSid: sid, startedAt: isoVor(60), answeredAt: isoVor(60), maxDurationS: 1_800 });

async function starteTelnyx(t) {
  const telnyx = await starteTelnyxUndElevenLabs();
  t.after(() => telnyx.close());
  telnyx.antworteSonst(texmlStatus("in-progress"));
  return telnyx;
}

const umgebungFuer = (telnyx, signer) => nachfrageUmgebung({ attrappe: telnyx, signer, kennung: "kundenregel", taktMs: TAKT_MS });

async function starteHermes(t, { calls, env = {} }) {
  const telnyx = await starteTelnyx(t);
  const signer = makeTelnyxSigner();
  const srv = await starteHermesAufTestdatenbank({
    env: { ...umgebungFuer(telnyx, signer), ...env },
    seed: seedState({ tenants: [BOOTSTRAP_TENANT_ID, ANDERER_KUNDE].map((id) => ({ id, status: "active", ownerName: "Jonas Beispiel", firstName: "Jonas" })), calls }),
  });
  t.after(() => srv.stop());
  await srv.hintergrund.anhalten();
  return { srv, telnyx, signer };
}

async function meldeSigniert({ srv, signer }, pfad, { typ, body }) {
  const zeit = String(nowSeconds());
  await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": typ, "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, body) },
    body,
  });
  await srv.hintergrund.abwarten();
}

const meldeLeitung = (hermes, { callId, leitung, ereignis }) =>
  meldeSigniert(hermes, `/voice/vorspann?callId=${callId}`, {
    typ: "application/json",
    body: JSON.stringify({ data: { id: `evt-${ereignis}-${leitung}`, event_type: ereignis, payload: { call_control_id: leitung } } }),
  });

const meldeTexmlEnde = (hermes, { callId, leitung }) =>
  meldeSigniert(hermes, `/voice/status?callId=${callId}`, {
    typ: "application/x-www-form-urlencoded",
    body: new URLSearchParams({ CallSid: leitung, CallStatus: "completed" }).toString(),
  });

const WARTEZEIT_VORBEI_SQL = "UPDATE leitung_auflegen SET faellig_um = now() - interval '1 second'";

async function naechsterFaelligerTakt(srv) {
  await srv.sql(WARTEZEIT_VORBEI_SQL);
  await srv.hintergrund.starte("fristen");
}

test("Lehnt Telnyx das Auflegen zweier Leitungen von zwei Kunden mit 500 ab, legt Hermes im nächsten fälligen Takt jede genau einmal erneut auf", GRENZE, async (t) => {
  const hermes = await starteHermes(t, { calls: [beendeterAnruf("call_a", BOOTSTRAP_TENANT_ID), beendeterAnruf("call_b", ANDERER_KUNDE)] });
  const { srv, telnyx } = hermes;
  telnyx.antworteAufAuflegen("cc_a", fehler(500));
  telnyx.antworteAufAuflegen("cc_b", fehler(500));
  await meldeLeitung(hermes, { callId: "call_a", leitung: "cc_a", ereignis: "call.answered" });
  await meldeLeitung(hermes, { callId: "call_b", leitung: "cc_b", ereignis: "call.answered" });
  assert.deepEqual(telnyx.alleAufgelegten(), ["cc_a", "cc_b"], "Vorbedingung: der erste Versuch je Leitung");

  await naechsterFaelligerTakt(srv);

  assert.deepEqual(telnyx.alleAufgelegten().toSorted(), ["cc_a", "cc_a", "cc_b", "cc_b"], "Auflegebefehle nach dem fälligen Takt");
});

async function taktNachWeiteren(srv, sekunden) {
  await srv.sql("UPDATE leitung_auflegen SET faellig_um = faellig_um - $1 * interval '1 second'", [sekunden]);
  await srv.hintergrund.starte("fristen");
}

test("Lehnt Telnyx bei 25 Sekunden Grundabstand auch den zweiten Auflegebefehl ab, kommt der dritte nicht schon nach 30, sondern erst nach 50 Sekunden", GRENZE, async (t) => {
  const hermes = await starteHermes(t, { calls: [beendeterAnruf("call_a", BOOTSTRAP_TENANT_ID)], env: { AUFLEGEN_ERNEUT_MS: "25000" } });
  const { srv, telnyx } = hermes;
  telnyx.antworteAufAuflegen("cc_a", fehler(500));
  await meldeLeitung(hermes, { callId: "call_a", leitung: "cc_a", ereignis: "call.answered" });
  await taktNachWeiteren(srv, 25);
  assert.equal(telnyx.aufgelegt("cc_a"), 2, "Vorbedingung: der zweite Befehl kommt nach dem Grundabstand von 25 Sekunden");

  await taktNachWeiteren(srv, 30);
  assert.equal(telnyx.aufgelegt("cc_a"), 2, "Auflegebefehle 30 Sekunden nach dem zweiten");
  await taktNachWeiteren(srv, 20);
  assert.equal(telnyx.aufgelegt("cc_a"), 3, "Auflegebefehle 50 Sekunden nach dem zweiten");
});

const BESTAETIGUNGEN = [
  {
    fall: "call.hangup für eine Leitung der Anrufsteuerung",
    anruf: beendeterAnruf("call_offen", BOOTSTRAP_TENANT_ID),
    legeAuf: (hermes) => meldeLeitung(hermes, { callId: "call_offen", leitung: "leitung_offen", ereignis: "call.answered" }),
    bestaetige: (hermes) => meldeLeitung(hermes, { callId: "call_offen", leitung: "leitung_offen", ereignis: "call.hangup" }),
  },
  {
    fall: "das Ende eines eingehenden Anrufs über /voice/status",
    anruf: laufenderEingehenderAnruf("call_offen", "leitung_offen"),
    legeAuf: ({ srv }) => brichAb(srv, "call_offen"),
    bestaetige: (hermes) => meldeTexmlEnde(hermes, { callId: "call_offen", leitung: "leitung_offen" }),
  },
  {
    fall: "das Ende über /voice/status zu einem Anruf, den Hermes nicht mehr gespeichert hat",
    anruf: laufenderEingehenderAnruf("call_offen", "leitung_offen"),
    legeAuf: ({ srv }) => brichAb(srv, "call_offen"),
    bestaetige: async (hermes) => {
      await hermes.srv.sql("DELETE FROM call WHERE id = 'call_offen'");
      await meldeTexmlEnde(hermes, { callId: "call_offen", leitung: "leitung_offen" });
    },
  },
];

async function brichAb(srv, callId) {
  const { status } = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  assert.equal(status, HTTP_OK, "der Kunde bricht den Anruf ab");
  await srv.hintergrund.abwarten();
}

for (const { fall, anruf, legeAuf, bestaetige } of BESTAETIGUNGEN)
  test(`Meldet Telnyx ${fall}, legt Hermes diese Leitung nicht noch einmal auf, und ihr Platz ist frei für den nächsten Anruf`, GRENZE, async (t) => {
    const hermes = await starteHermes(t, { calls: [anruf], env: NUR_EIN_PLATZ });
    const { srv, telnyx } = hermes;
    await legeAuf(hermes);
    await naechsterFaelligerTakt(srv);
    assert.equal(telnyx.aufgelegt("leitung_offen"), 2, "ohne Bestätigung legt Hermes erneut auf");
    const wartender = await legeAnruf(srv, "+4915112997488");
    assert.equal(telnyx.gewaehlt(calleeVon(wartender)), false, "Vorbedingung: die offene Leitung belegt den einzigen Platz");

    await bestaetige(hermes);
    await naechsterFaelligerTakt(srv);

    assert.equal(telnyx.aufgelegt("leitung_offen"), 2, "nach der Bestätigung folgt kein weiterer Auflegebefehl");
    await warteAuf(
      () => "Hermes wählt den wartenden Anruf, sobald der einzige Platz frei ist",
      (signal) => srv.warteBis({ signal }, () => telnyx.gewaehlt(calleeVon(wartender)), [telnyx.ereignisse]),
      t.signal,
    );
  });

const FAELLIGE_LEITUNGEN = Array.from({ length: 20 }, (_, nr) => `leitung_${String(nr).padStart(2, "0")}`);
const FAELLIGE_SQL = `INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um, versuche)
  SELECT leitung, 'callControl', 'telnyx', 'call_' || leitung, 'kunde_' || leitung, now(), 1 FROM unnest($1::text[]) AS leitung`;

test("Takten zwei Instanzen gleichzeitig, während 20 Leitungen von 20 Kunden auf das Auflegen warten, bekommt Telnyx für jede Leitung genau einen Befehl", GRENZE, async (t) => {
  const telnyx = await starteTelnyx(t);
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const { a, b } = await zweiProzesseAnAdresse(t, db.adresse, umgebungFuer(telnyx, makeTelnyxSigner()));
  await Promise.all([a.hintergrund.anhalten(), b.hintergrund.anhalten()]);
  await mitVerbindung(adminAdresse(db.adresse), async (verwaltung) => {
    await verwaltung.query(FAELLIGE_SQL, [FAELLIGE_LEITUNGEN]);
  });

  await Promise.all([a.hintergrund.starte("fristen"), b.hintergrund.starte("fristen")]);

  assert.deepEqual(telnyx.alleAufgelegten().toSorted(), FAELLIGE_LEITUNGEN);
});
