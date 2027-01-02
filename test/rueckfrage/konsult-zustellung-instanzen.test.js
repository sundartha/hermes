import assert from "node:assert/strict";
import { before, test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { gemeinsamerStart } from "../gemeinsam/gemeinsamer-start.js";
import { anrufLesenDauertZuLange, anrufLesenWiederSchnell } from "../gemeinsam/lesefrist-ablaufen-lassen.js";
import { FRAGE, FREMDER, KUNDE, mitRueckfragePaar } from "../gemeinsam/rueckfrage-paar.js";
import { verwaltungArbeitetFuer } from "../gemeinsam/test-rolle.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { warteBis } from "../pg-helpers.js";

const GRENZE = Object.freeze({ timeout: 120_000 });
const ZUSTELLFRIST_MS = 2_000;
const BESTAETIGUNGSFRIST_MS = 22_000;
const ANTWORTFRIST_MS = 30_000;
const FRISTEN = Object.freeze({
  EL_CONSULT_DELIVERY_MS: "2000",
  EL_CONSULT_ACK_MS: "20000",
  EL_CONSULT_ANSWER_MS: "30000",
});
const ZEITPUNKT = /^\d{4}-\d{2}-\d{2}T/;

let paar;
before(async (t) => {
  paar = await gemeinsamerStart(t, (kontext, lauf) => mitRueckfragePaar(kontext, { env: FRISTEN }, lauf));
}, GRENZE);

const ohneAntwort = ({ status, reason }) => ({ status, reason });

test("Holt der Auftraggeber die Rückfrage von Instanz A über Instanz B ab und bestätigt nicht, bekommt der Agent erst nach der Bestätigungsfrist timeout mit not_acked", GRENZE, async (t) => {
  const { a, b } = paar;
  await paar.mitAnruf(t, "call_kz_1", async (anruf) => {
    const agent = anruf.agentFragt(a);
    await anruf.gestellteRueckfrage();
    assert.equal((await anruf.abgerufen(b)).event, "consult");
    const { askDeliveredAt } = await anruf.rueckfrage();
    assert.match(askDeliveredAt, ZEITPUNKT);
    assert.equal((await anruf.abgerufen(b)).event, "consult");
    assert.equal((await anruf.rueckfrage()).askDeliveredAt, askDeliveredAt, "die erste Abholung zählt");

    await uhrVorstellen(a, BESTAETIGUNGSFRIST_MS);
    assert.deepEqual(ohneAntwort(await agent), { status: "timeout", reason: "not_acked" });
    const { status, timeoutReason } = await anruf.geschlosseneRueckfrage();
    assert.deepEqual({ status, timeoutReason }, { status: "timed_out", timeoutReason: "not_acked" });
  });
});

test("Antwortet der Auftraggeber nach der Zustellfrist auf eine über Instanz B abgeholte Rückfrage, bekommt der Agent die Antwort", GRENZE, async (t) => {
  const { a, b } = paar;
  await paar.mitAnruf(t, "call_kz_antwort", async (anruf) => {
    const agent = anruf.agentFragt(a);
    const { id } = await anruf.gestellteRueckfrage();
    assert.equal((await anruf.abgerufen(b)).event, "consult");
    await uhrVorstellen(a, BESTAETIGUNGSFRIST_MS - 1);
    assert.equal((await anruf.antworte(a, id)).status, 200);
    assert.deepEqual(await agent, { status: "answered", reason: null, answer: "Ja" });
  });
});

test("Antwortet der Auftraggeber über Instanz B, während der Agent auf Instanz A wartet, bekommt der Agent die Antwort", GRENZE, async (t) => {
  const { a, b } = paar;
  await paar.mitAnruf(t, "call_kz_antwort_b", async (anruf) => {
    const agent = anruf.agentFragt(a);
    const { id } = await anruf.gestellteRueckfrage();
    await anruf.bisGewartetWird(a);
    assert.equal((await anruf.antworte(b, id)).status, 200);
    assert.deepEqual(await agent, { status: "answered", reason: null, answer: "Ja" });
  });
});

const FREMDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    max_duration_s, consults)
  VALUES ($1, $2, $1 || '_token', 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2), '+4915112340000', 'Test', now()::text,
    300, $3::jsonb)`;
const FREMDE_RUECKFRAGE_SQL = "SELECT consults->0 AS rueckfrage FROM call WHERE id = $1";

test("Holt ein Kunde seine Rückfrage ab, gilt die Rückfrage eines anderen Kunden mit derselben Kennung nicht als abgeholt", GRENZE, async (t) => {
  const { a, b, sql } = paar;
  await paar.mitAnruf(t, "call_kz_3", async (anruf) => {
    const agent = anruf.agentFragt(a);
    const gestellt = await anruf.gestellteRueckfrage();
    await verwaltungArbeitetFuer(sql, FREMDER.id);
    await sql(FREMDER_ANRUF_SQL, ["call_kz_fremd", FREMDER.id, JSON.stringify([gestellt])]);
    await verwaltungArbeitetFuer(sql, KUNDE.id);
    assert.equal((await anruf.abgerufen(b)).event, "consult");
    assert.match((await anruf.rueckfrage()).askDeliveredAt, ZEITPUNKT);
    const { rows } = await sql(FREMDE_RUECKFRAGE_SQL, ["call_kz_fremd"]);
    assert.deepEqual(rows[0].rueckfrage, gestellt);
    await anruf.antworte(a, gestellt.id);
    await agent;
  });
});

test("Lässt sich der Anruf während des Wartens nicht lesen, bekommt der Agent nach der Zustellfrist not_delivered statt eines Fehlers", GRENZE, async (t) => {
  const { a, sql } = paar;
  await paar.mitAnruf(t, "call_kz_4", async (anruf) => {
    const agent = anruf.agentFragt(a);
    await anruf.gestellteRueckfrage();
    await anrufLesenDauertZuLange(sql);
    try {
      await uhrVorstellen(a, ZUSTELLFRIST_MS);
      assert.deepEqual(ohneAntwort(await agent), { status: "timeout", reason: "not_delivered" });
    } finally {
      await anrufLesenWiederSchnell(sql);
    }
  });
});

const notierenDerAbfrage = (callId) => ({
  tabelle: "call",
  bei: "UPDATE",
  wenn: `NEW.id = '${callId}' AND NEW.consult_polled_at_ms IS DISTINCT FROM OLD.consult_polled_at_ms`,
});

test("Lässt sich nicht notieren, dass der Auftraggeber nach Rückfragen fragt, bekommt er die offene Rückfrage trotzdem, und sie gilt als abgeholt", GRENZE, async (t) => {
  const { a, b, sql } = paar;
  await paar.mitAnruf(t, "call_kz_notieren", async (anruf) => {
    const agent = anruf.agentFragt(a);
    const { id } = await anruf.gestellteRueckfrage();
    const stoerung = await stoereDatenbank(t, sql, notierenDerAbfrage(anruf.id));
    const antwort = await anruf.abrufen(b);
    await stoerung.beheben();
    const { event, eventId, questions } = await antwort.json();
    assert.deepEqual({ status: antwort.status, event, eventId, questions }, { status: 200, event: "consult", eventId: id, questions: [FRAGE] });
    assert.match((await anruf.rueckfrage()).askDeliveredAt, ZEITPUNKT);
    await anruf.antworte(a, id);
    await agent;
  });
});

const TOR = 604401;
const TOR_FUNKTION_SQL = `CREATE FUNCTION schreib_tor() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN PERFORM pg_advisory_lock(${TOR}); PERFORM pg_advisory_unlock(${TOR}); RETURN NEW; END $$`;
const TOR_VOR_DER_ZEILENSPERRE_SQL = `CREATE TRIGGER schreib_tor BEFORE UPDATE OF consults ON call
  FOR EACH STATEMENT EXECUTE FUNCTION schreib_tor()`;
const TOR_MIT_GESPERRTER_ZEILE_SQL = `CREATE TRIGGER schreib_tor BEFORE UPDATE ON call
  FOR EACH ROW WHEN (OLD.id = 'call_kz_flush_1') EXECUTE FUNCTION schreib_tor()`;
const AM_TOR_SQL = `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = ${TOR} AND NOT granted
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
const AN_DER_ZEILE_SQL = `SELECT 1 FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event <> 'advisory'`;
const RUECKFRAGE_BEANTWORTET_SQL = `UPDATE call SET consults = jsonb_set(consults, '{0,status}', '"answered"') WHERE id = $1`;

async function mitGeschlossenemTor(t, torSql, lauf) {
  const { sql, sperren } = paar;
  const wartetJemand = (abfrage) =>
    warteBis(t, { quellen: [sperren] }, async () => Boolean(await sperren.lesen()) && (await sql(abfrage)).rows.length > 0);
  await sql(TOR_FUNKTION_SQL);
  await sql(torSql);
  await sql("SELECT pg_advisory_lock($1)", [TOR]);
  try {
    await lauf({
      jemandAmTor: () => wartetJemand(AM_TOR_SQL),
      jemandAnDerZeile: () => wartetJemand(AN_DER_ZEILE_SQL),
      oeffne: () => sql("SELECT pg_advisory_unlock_all()"),
    });
  } finally {
    await sql("SELECT pg_advisory_unlock_all()");
    await sql("DROP FUNCTION schreib_tor() CASCADE");
  }
}

test("Wird die Rückfrage beantwortet, während Instanz B sie gerade ausliefert, gilt sie nicht nachträglich als abgeholt", GRENZE, async (t) => {
  const { a, b, sql } = paar;
  await paar.mitAnruf(t, "call_kz_answered", async (anruf) => {
    const agent = anruf.agentFragt(a);
    await anruf.gestellteRueckfrage();
    await mitGeschlossenemTor(t, TOR_VOR_DER_ZEILENSPERRE_SQL, async (tor) => {
      const abruf = anruf.abgerufen(b);
      await tor.jemandAmTor();
      await sql(RUECKFRAGE_BEANTWORTET_SQL, [anruf.id]);
      await tor.oeffne();
      assert.equal((await abruf).event, "consult");
    });
    const { status, askDeliveredAt } = await anruf.rueckfrage();
    assert.deepEqual({ status, askDeliveredAt }, { status: "answered", askDeliveredAt: undefined });
    await agent;
  });
});

test("Schreibt Instanz A den Anruf, während Instanz B die Rückfrage abholt, bleibt die Abholung gespeichert, und der Agent bekommt erst nach der Antwortfrist timeout", GRENZE, async (t) => {
  const { a, b } = paar;
  await paar.mitAnruf(t, "call_kz_flush_1", async (anruf) => {
    const agent = anruf.agentFragt(a);
    const { id } = await anruf.gestellteRueckfrage();
    await mitGeschlossenemTor(t, TOR_MIT_GESPERRTER_ZEILE_SQL, async (tor) => {
      const quittung = anruf.quittiere(a, id);
      await tor.jemandAmTor();
      const abruf = anruf.abgerufen(b);
      await tor.jemandAnDerZeile();
      await tor.oeffne();
      assert.equal((await quittung).status, 200);
      assert.equal((await abruf).event, "consult");
    });
    const { askDeliveredAt } = await anruf.rueckfrage();
    assert.match(askDeliveredAt, ZEITPUNKT);

    await uhrVorstellen(a, ANTWORTFRIST_MS);
    assert.deepEqual(ohneAntwort(await agent), { status: "timeout", reason: "timeout" });
    const danach = await anruf.geschlosseneRueckfrage();
    assert.equal(danach.status, "timed_out");
    assert.equal(danach.timeoutReason, "timeout");
    assert.equal(danach.askDeliveredAt, askDeliveredAt);
  });
});

const ERSTE_ZUSTELLZEIT = "2020-01-01T00:00:00.000Z";
const ZUSTELLZEIT_SETZEN_SQL = `UPDATE call SET consults = jsonb_set(consults, '{0,askDeliveredAt}', to_jsonb($2::text)) WHERE id = $1`;

test("Bestätigt der Auftraggeber eine abgeholte Rückfrage, bleibt die Zustellzeit stehen, die in der Datenbank steht", GRENZE, async (t) => {
  const { a, sql } = paar;
  await paar.mitAnruf(t, "call_kz_flush_2", async (anruf) => {
    const agent = anruf.agentFragt(a);
    const { id } = await anruf.gestellteRueckfrage();
    assert.equal((await anruf.abgerufen(a)).event, "consult");
    await sql(ZUSTELLZEIT_SETZEN_SQL, [anruf.id, ERSTE_ZUSTELLZEIT]);
    assert.equal((await anruf.quittiere(a, id)).status, 200);
    assert.equal((await anruf.rueckfrage()).askDeliveredAt, ERSTE_ZUSTELLZEIT);
    await anruf.antworte(a, id);
    await agent;
  });
});

test("Bestätigt jemand eine Rückfrage, die niemand abgeholt hat, gilt sie weiter als nicht zugestellt, und der Agent bekommt nach der Zustellfrist not_delivered", GRENZE, async (t) => {
  const { a } = paar;
  await paar.mitAnruf(t, "call_kz_flush_3", async (anruf) => {
    const agent = anruf.agentFragt(a);
    const { id } = await anruf.gestellteRueckfrage();
    assert.equal((await anruf.quittiere(a, id)).status, 200);
    await uhrVorstellen(a, ZUSTELLFRIST_MS);
    assert.deepEqual(ohneAntwort(await agent), { status: "timeout", reason: "not_delivered" });
    const { status, timeoutReason, askDeliveredAt } = await anruf.geschlosseneRueckfrage();
    assert.deepEqual({ status, timeoutReason, askDeliveredAt }, { status: "timed_out", timeoutReason: "not_delivered", askDeliveredAt: undefined });
  });
});
