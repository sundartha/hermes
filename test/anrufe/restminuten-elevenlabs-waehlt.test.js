import assert from "node:assert/strict";
import { before, test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGeteiltesHermes } from "./elevenlabs-waehlt-geteilt.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE = { timeout: 120_000 };

const BUCHEN_SQL = `INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at)
  VALUES ($1, $2, 'voice_minute', $3, 0, '2026-06-01T00:00:00.000Z')`;
const zwoelfMinutenNachDerAnnahmeVerbraucht = ({ id }) => [
  `CREATE FUNCTION minuten_verbraucht() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN
     INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at)
       VALUES ('ue_nach_annahme', NEW.tenant_id, 'voice_minute', 12, 0, '2026-06-01T00:00:00.000Z');
     RETURN NULL; END $f$`,
  `CREATE TRIGGER minuten_verbraucht AFTER INSERT ON call FOR EACH ROW WHEN (NEW.tenant_id = '${id}') EXECUTE FUNCTION minuten_verbraucht()`,
];
const GRENZE_SQL = `SELECT c.max_duration_s, f.faellig_um FROM call c
  LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'hoechstdauer' WHERE c.id = $1`;
const GRENZE_ERREICHT_SQL = "UPDATE anruf_frist SET faellig_um = now() - interval '1 second' WHERE call_id = $1 AND art = 'hoechstdauer'";

const spaeter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();
const iso = (zeitpunkt) => zeitpunkt && new Date(zeitpunkt).toISOString();

const minutenLesen = (kunde, wenn = "true") => ({ tabelle: "usage_event", bei: "lesen", wenn: `gelesen.tenant_id = '${kunde.id}' AND ${wenn}` });

let geteilt;
before(async (t) => {
  geteilt = await starteGeteiltesHermes(t, {
    kennung: "restminuten_9974",
    faelle: 9,
    angaben: { stripePlanSlug: "starter" },
    env: { MINUTEN_STARTER: "30", WEBHOOK_ZUSTELLUNG_SECRET },
  });
});

const bucheMinuten = ({ srv, kunde }, { id, minuten }) => srv.sql(BUCHEN_SQL, [`${id}_${kunde.id}`, kunde.id, minuten]);

async function kundeMitZwoelfRestminuten() {
  const fall = await geteilt.naechsterFall();
  await bucheMinuten(fall, { id: "ue_vorab", minuten: 18 });
  return fall;
}

async function klingelnderAnruf(fall) {
  const callId = await fall.starteAngenommen();
  const [{ startedAt }] = await fall.anrufe();
  await uhrVorstellen(fall.srv, 10_000);
  const abgehobenUm = spaeter(startedAt, 5_000);
  return { callId, abgehobenUm, abgehoben: fall.meldungZu({ typ: "call.answered", um: abgehobenUm }) };
}

async function grenzeVon(srv, callId) {
  const [zeile] = (await srv.sql(GRENZE_SQL, [callId])).rows;
  return { sekunden: zeile.max_duration_s, endetUm: iso(zeile.faellig_um) };
}

async function endeVon(srv, callId) {
  const [zeile] = (await srv.sql(ENDE_SQL, [callId])).rows;
  return { status: zeile.status, grund: zeile.failure_reason, beendetUm: iso(zeile.ended_at), minuten: zeile.minuten };
}

async function beendet(t, srv, callId) {
  let ende;
  await warteAuf(
    () => `Hermes beendet den Anruf, der Anruf ist aber noch „${ende?.status}“`,
    (signal) =>
      srv.warteBis({ signal }, async () => {
        ende = await endeVon(srv, callId);
        return ende.status !== "active";
      }),
    t.signal,
  );
  return ende;
}

test("Hat ein Kunde noch 12 Restminuten, begrenzt der Auftrag an ElevenLabs das Gespräch auf 720 Sekunden, und der Agent kennt dieselbe Grenze", ZEITGRENZE, async () => {
  const fall = await kundeMitZwoelfRestminuten();

  const { status, koerper } = await fall.starte();

  assert.equal(status, 200, JSON.stringify(koerper));
  const grenzen = fall.auftraege().map(({ conversation_initiation_client_data: inhalt }) => ({
    hoechstdauer: inhalt.conversation_config_override.conversation?.max_duration_seconds,
    imGespraech: inhalt.dynamic_variables.call_limit_s,
  }));
  assert.deepEqual(grenzen, [{ hoechstdauer: 720, imGespraech: "720" }]);
});

test("Sind die Restminuten zwischen Annahme und Wahl aufgebraucht, wird niemand angerufen, und der Anruf nennt diesen Grund", ZEITGRENZE, async () => {
  const fall = await kundeMitZwoelfRestminuten();
  for (const anweisung of zwoelfMinutenNachDerAnnahmeVerbraucht(fall.kunde)) await fall.srv.sql(anweisung);

  await fall.starte();

  assert.equal(fall.auftraege().length, 0, "Aufträge an ElevenLabs");
  const { status, failureReason } = (await fall.anrufe())[0];
  assert.deepEqual({ status, failureReason }, { status: "failed", failureReason: "not-placed:minuten_aufgebraucht" });
});

test("Kann Hermes die Restminuten vor der Wahl nicht lesen, wird niemand angerufen, und der Anruf endet als nicht gewählt", ZEITGRENZE, async (t) => {
  const fall = await kundeMitZwoelfRestminuten();
  const stoerung = await stoereDatenbank(t, fall.srv.sql, minutenLesen(fall.kunde, `EXISTS (SELECT FROM call WHERE to_e164 = '${fall.ziel}')`));

  await fall.starte();
  await stoerung.zurueckziehen();

  assert.equal(fall.auftraege().length, 0, "Aufträge an ElevenLabs");
  const { status, failureReason } = (await fall.anrufe())[0];
  assert.deepEqual({ status, failureReason }, { status: "failed", failureReason: "not-placed:auftrag-nicht-vorbereitet" });
});

test("Spricht ein Kunde mit 12 Restminuten 12 Minuten ab dem Abheben, legt Hermes auf, nennt die Höchstdauer als Grund und bucht 12 Minuten", ZEITGRENZE, async (t) => {
  const fall = await kundeMitZwoelfRestminuten();
  const { srv } = fall;
  const { callId, abgehobenUm, abgehoben } = await klingelnderAnruf(fall);
  const endetUm = spaeter(abgehobenUm, 720_000);

  assert.equal(await stelleMeldungZu(srv, abgehoben), 200);
  assert.deepEqual(await grenzeVon(srv, callId), { sekunden: 720, endetUm }, "Grenze nach dem Abheben");
  assert.deepEqual(fall.aufgelegt(), [], "vor der Grenze");
  await setzeFrist(srv.sql, { callId, art: "geld", inZeit: "1 hour" });
  await srv.sql(GRENZE_ERREICHT_SQL, [callId]);
  await uhrVorstellen(srv, 720_000);
  await srv.hintergrund.starte("fristen");

  assert.deepEqual(await beendet(t, srv, callId), { status: "completed", grund: "max-duration-cap", beendetUm: endetUm, minuten: 12 });
  await srv.hintergrund.abwarten();
  assert.deepEqual(fall.aufgelegt(), [fall.leitung]);
});

test("Verbraucht ein anderer Anruf des Kunden die Restminuten, während das Gespräch läuft, legt Hermes auf und nennt die aufgebrauchten Minuten als Grund", ZEITGRENZE, async (t) => {
  const fall = await kundeMitZwoelfRestminuten();
  const { srv } = fall;
  const { callId, abgehoben } = await klingelnderAnruf(fall);
  assert.equal(await stelleMeldungZu(srv, abgehoben), 200);
  assert.equal((await endeVon(srv, callId)).status, "active", "nach dem Abheben");

  await bucheMinuten(fall, { id: "ue_anderer_anruf", minuten: 12 });
  await setzeFrist(srv.sql, { callId, art: "geld", inZeit: "-1 second" });
  await srv.hintergrund.starte("fristen");

  const { status, grund } = await beendet(t, srv, callId);
  assert.deepEqual({ status, grund }, { status: "completed", grund: "budget-exhausted" });
  await srv.hintergrund.abwarten();
  assert.deepEqual(fall.aufgelegt(), [fall.leitung]);
});

test("Hat der Angerufene nach zwei Minuten aufgelegt, die Meldung davon ging aber verloren, bucht Hermes zwei Minuten, sobald ein anderer Anruf die Restminuten verbraucht", ZEITGRENZE, async (t) => {
  const nachZweiMinutenFertig = { status: "done", transcript: [], metadata: { call_duration_secs: 120, error: null } };
  const fall = await kundeMitZwoelfRestminuten();
  fall.gespraechIstFertig(nachZweiMinutenFertig);
  const { srv } = fall;
  const { callId, abgehobenUm, abgehoben } = await klingelnderAnruf(fall);
  assert.equal(await stelleMeldungZu(srv, abgehoben), 200);

  await uhrVorstellen(srv, 600_000);
  await bucheMinuten(fall, { id: "ue_anderer_anruf", minuten: 12 });
  await setzeFrist(srv.sql, { callId, art: "geld", inZeit: "-1 second" });
  await srv.hintergrund.starte("fristen");

  assert.deepEqual(await beendet(t, srv, callId), { status: "completed", grund: null, beendetUm: spaeter(abgehobenUm, 120_000), minuten: 2 });
  await srv.hintergrund.abwarten();
  assert.deepEqual(fall.aufgelegt(), [fall.leitung]);
});

test("Sind die Restminuten beim Abheben schon aufgebraucht, legt Hermes sofort auf, nennt diesen Grund und bucht nichts", ZEITGRENZE, async () => {
  const fall = await kundeMitZwoelfRestminuten();
  const { srv } = fall;
  const { callId, abgehobenUm, abgehoben } = await klingelnderAnruf(fall);
  await bucheMinuten(fall, { id: "ue_waehrend_klingeln", minuten: 12 });

  assert.equal(await stelleMeldungZu(srv, abgehoben), 200);

  assert.deepEqual(fall.aufgelegt(), [fall.leitung]);
  assert.deepEqual(await endeVon(srv, callId), { status: "completed", grund: "budget-exhausted", beendetUm: abgehobenUm, minuten: 0 });
});

test("Kann Hermes die Restminuten beim Abheben nicht lesen, legt es nicht auf, sondern antwortet 503, und die Wiederholung eine Minute später setzt die Grenze ab dem Abheben", ZEITGRENZE, async (t) => {
  const fall = await kundeMitZwoelfRestminuten();
  const { srv } = fall;
  const { callId, abgehobenUm, abgehoben } = await klingelnderAnruf(fall);
  const stoerung = await stoereDatenbank(t, srv.sql, minutenLesen(fall.kunde));

  const waehrendDerStoerung = await stelleMeldungZu(srv, abgehoben);
  await stoerung.zurueckziehen();

  assert.equal(waehrendDerStoerung, 503);
  assert.equal((await endeVon(srv, callId)).status, "active", "nach der ersten Zustellung");
  await uhrVorstellen(srv, 60_000);
  assert.equal(await stelleMeldungZu(srv, abgehoben), 200, "Wiederholung derselben Zustellung");
  assert.deepEqual(await grenzeVon(srv, callId), { sekunden: 720, endetUm: spaeter(abgehobenUm, 720_000) });
  assert.deepEqual(fall.aufgelegt(), []);
});

test("Meldet Telnyx dasselbe Abheben noch einmal, nachdem ein anderer Anruf die Restminuten verbraucht hat, läuft das Gespräch mit seiner alten Grenze weiter", ZEITGRENZE, async () => {
  const fall = await kundeMitZwoelfRestminuten();
  const { srv } = fall;
  const { callId, abgehobenUm, abgehoben } = await klingelnderAnruf(fall);
  assert.equal(await stelleMeldungZu(srv, abgehoben), 200);
  await setzeFrist(srv.sql, { callId, art: "geld", inZeit: "1 hour" });
  await bucheMinuten(fall, { id: "ue_anderer_anruf", minuten: 12 });

  const nochEinmal = fall.meldungZu({ typ: "call.answered", um: abgehobenUm });
  assert.equal(await stelleMeldungZu(srv, nochEinmal), 200);

  assert.equal((await endeVon(srv, callId)).status, "active");
  assert.deepEqual(await grenzeVon(srv, callId), { sekunden: 720, endetUm: spaeter(abgehobenUm, 720_000) });
  assert.deepEqual(fall.aufgelegt(), []);
});
