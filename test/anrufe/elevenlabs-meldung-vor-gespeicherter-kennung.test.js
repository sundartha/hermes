import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";

import { CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { ELEVENLABS_AUFLEGEN_SCHLUESSEL, ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { makeTelnyxSigner } from "../helpers.js";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { ENDET_BESETZT, kundeSieht, LAEUFT, sendeMeldung, signaturkopf, startGescheitert } from "./elevenlabs-meldung-senden.js";
import { adminAdresse, mitZweiHermesAufPostgres, neueAnrufe, postgresVorhanden } from "./hermes-mit-postgres.js";
import { gespraechVon, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const RUHIGER_TAKT_MS = 600_000;
const EL_PLAETZE = 4;
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'elevenlabs', $2, 'infinity')`;
const ANRUF_VORBEREITEN_SQL = [
  `CREATE FUNCTION start_schon_versucht() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN
     INSERT INTO anrufstart_marker (call_id, tenant_id, versucht_at) VALUES (NEW.id, NEW.tenant_id, clock_timestamp());
     RETURN NULL; END $f$`,
  `CREATE TRIGGER start_schon_versucht AFTER INSERT ON call FOR EACH ROW EXECUTE FUNCTION start_schon_versucht()`,
  `CREATE FUNCTION hoechstdauer_vorgeben() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
     NEW.max_duration_s := 600;
     RETURN NEW; END $f$`,
  `CREATE TRIGGER hoechstdauer_vorgeben BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION hoechstdauer_vorgeben()`,
];
const WARTEPLAETZE_LEEREN_SQL = "DELETE FROM leitungsplatz WHERE richtung = 'wartend'";
const ANRUF_SQL = `SELECT c.to_e164 AS ziel, c.tenant_id AS mandant, c.elevenlabs_conversation_id AS gespraech,
    EXISTS (SELECT FROM anruf_frist f WHERE f.call_id = c.id AND f.art = 'hoechstdauer') AS start_abgeschlossen
  FROM call c WHERE c.id = $1`;
const LEITUNGSKENNUNG_SQL = "UPDATE call SET call_control_id = 'cc_' || id WHERE id = $1";
const ABLAGE_SQL = "SELECT * FROM anrufstart_fehler WHERE konversation_hash = $1";
const ABLAGE_ALTER_SQL = "UPDATE anrufstart_fehler SET gemeldet_um = now() - make_interval(mins => $2) WHERE konversation_hash = $1";
const ABLAGE_SPERREN_SQL = "LOCK TABLE anrufstart_fehler IN ACCESS EXCLUSIVE MODE";
const WARTENDE_SQL = `SELECT count(DISTINCT pid)::int AS anzahl FROM pg_locks
  WHERE NOT granted AND relation = 'anrufstart_fehler'::regclass`;

const pruefsumme = (callId) => createHash("sha256").update(gespraechVon(callId)).digest("hex");

async function starteAnbieter() {
  const gespraeche = new Map();
  const zustand = { tor: Promise.withResolvers() };
  const attrappe = await starteTelnyxUndElevenLabs({
    gespraechsliste: async () => {
      await zustand.tor.promise;
      return [...gespraeche.keys()];
    },
    gespraech: (_stand, kennung) => ({
      ...CONVERSATION_IN_PROGRESS,
      conversation_id: kennung,
      conversation_initiation_client_data: { dynamic_variables: gespraeche.get(kennung) },
    }),
  });
  return {
    attrappe,
    kennungZurueckhalten: () => (zustand.tor = Promise.withResolvers()),
    kennungHerausgeben: () => zustand.tor.resolve(),
    kenntAnruf: (callId, { ziel, mandant }) =>
      gespraeche.set(gespraechVon(callId), { callee: ziel, tenant_token: mandantenTokenFuer({ geheimnis: ELEVENLABS_AUFLEGEN_SCHLUESSEL, mandant }) }),
    async schliessen() {
      zustand.tor.resolve();
      await attrappe.close();
    },
  };
}

const umgebungFuer = (anbieter) => ({
  ...nachfrageUmgebung({ attrappe: anbieter.attrappe, signer: makeTelnyxSigner(), kennung: "zu_frueh", taktMs: RUHIGER_TAKT_MS }),
  ELEVENLABS_TOOL_TOKEN: ELEVENLABS_AUFLEGEN_SCHLUESSEL,
  ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS,
});

async function jederStartGiltAlsVersucht(sql) {
  for (let index = 0; index < EL_PLAETZE; index += 1) await sql(PLATZ_SQL, [`voll_${index}`, `t_voll_${index}`]);
  for (const anweisung of ANRUF_VORBEREITEN_SQL) await sql(anweisung);
}

const anrufe = neueAnrufe();

async function anrufOhneGespeicherteKennung({ srv, sql, anbieter }) {
  anbieter.kennungZurueckhalten();
  await sql(WARTEPLAETZE_LEEREN_SQL);
  const antwort = await anrufe.rufeAn(srv);
  assert.equal(antwort.status, 200, "Vorbedingung: Hermes nimmt den Anruf an");
  const { callId } = await antwort.json();
  const { rows } = await sql(ANRUF_SQL, [callId]);
  anbieter.kenntAnruf(callId, rows[0]);
  return callId;
}

function melde(srv, callId) {
  const rohtext = JSON.stringify(startGescheitert(callId));
  return sendeMeldung(srv, rohtext, signaturkopf(rohtext));
}

const kennungVerarbeitet = async ({ srv, sql }, callId) => {
  const { rows } = await sql(ANRUF_SQL, [callId]);
  if (rows[0].gespraech !== gespraechVon(callId)) return false;
  return rows[0].start_abgeschlossen || (await kundeSieht(srv, callId)).benachrichtigungen > 0;
};

const umgebung = {};

before(async () => {
  umgebung.anbieter = await starteAnbieter();
  umgebung.srv = await starteHermesAufTestdatenbank({ env: umgebungFuer(umgebung.anbieter) });
  umgebung.sql = umgebung.srv.sql;
  await jederStartGiltAlsVersucht(umgebung.sql);
}, START);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.anbieter?.schliessen();
});

async function hermesSpeichertKennung(t, callId) {
  umgebung.anbieter.kennungHerausgeben();
  await umgebung.srv.warteBis(t, () => kennungVerarbeitet(umgebung, callId));
  await umgebung.srv.hintergrund.abwarten();
}

test("Meldet ElevenLabs „besetzt“, bevor Hermes die Gesprächskennung gespeichert hat, endet der Anruf mit diesem Grund, sobald die Kennung da ist, und der Kunde bekommt eine Benachrichtigung", GRENZE, async (t) => {
  const callId = await anrufOhneGespeicherteKennung(umgebung);

  assert.equal((await melde(umgebung.srv, callId)).status, 200);
  assert.deepEqual(await kundeSieht(umgebung.srv, callId), LAEUFT, "vor dem Speichern der Kennung");
  await hermesSpeichertKennung(t, callId);

  assert.deepEqual(await kundeSieht(umgebung.srv, callId), ENDET_BESETZT);
});

test("Hat der Anruf beim Speichern der Gesprächskennung schon eine Leitungskennung von Telnyx, läuft er trotz der früheren Meldung weiter", GRENZE, async (t) => {
  const callId = await anrufOhneGespeicherteKennung(umgebung);
  await umgebung.sql(LEITUNGSKENNUNG_SQL, [callId]);

  assert.equal((await melde(umgebung.srv, callId)).status, 200);
  await hermesSpeichertKennung(t, callId);

  assert.deepEqual(await kundeSieht(umgebung.srv, callId), LAEUFT);
});

test("Kann Hermes die frühe Meldung nicht ablegen, bekommt ElevenLabs 503, und die wiederholte Meldung beendet den Anruf, sobald die Kennung da ist", GRENZE, async (t) => {
  const callId = await anrufOhneGespeicherteKennung(umgebung);
  const ausfall = await stoereDatenbank(t, umgebung.sql, { tabelle: "anrufstart_fehler", bei: "INSERT" });
  assert.equal((await melde(umgebung.srv, callId)).status, 503);
  await ausfall.beheben();

  assert.equal((await melde(umgebung.srv, callId)).status, 200);
  await hermesSpeichertKennung(t, callId);

  assert.deepEqual(await kundeSieht(umgebung.srv, callId), ENDET_BESETZT);
});

test("Ist die abgelegte Meldung beim Speichern der Kennung nicht lesbar, läuft der Anruf weiter, und die wiederholte Meldung beendet ihn", GRENZE, async (t) => {
  const callId = await anrufOhneGespeicherteKennung(umgebung);
  assert.equal((await melde(umgebung.srv, callId)).status, 200);
  const ausfall = await stoereDatenbank(t, umgebung.sql, { tabelle: "anrufstart_fehler", bei: "lesen" });
  await hermesSpeichertKennung(t, callId);
  await ausfall.beheben();
  assert.deepEqual(await kundeSieht(umgebung.srv, callId), LAEUFT);

  assert.equal((await melde(umgebung.srv, callId)).status, 200);

  assert.deepEqual(await kundeSieht(umgebung.srv, callId), ENDET_BESETZT);
});

test("Von einer frühen Meldung speichert Hermes nur die Prüfsumme der Gesprächskennung, den Grund und den Zeitpunkt", GRENZE, async () => {
  assert.equal((await melde(umgebung.srv, "call_nur_abgelegt")).status, 200);

  const { rows } = await umgebung.sql(ABLAGE_SQL, [pruefsumme("call_nur_abgelegt")]);
  assert.equal(rows.length, 1, "abgelegte Meldungen");
  const { gemeldet_um: gemeldetUm, ...rest } = rows[0];
  assert.deepEqual(rest, { konversation_hash: pruefsumme("call_nur_abgelegt"), grund: "busy" });
  assert.ok(gemeldetUm, "Zeitpunkt der Meldung");
});

test("Die nächste Meldung löscht eine vor 61 Minuten abgelegte und lässt eine vor 59 Minuten abgelegte stehen", GRENZE, async () => {
  const abgelegt = async (callId) => (await umgebung.sql(ABLAGE_SQL, [pruefsumme(callId)])).rows.length;
  await melde(umgebung.srv, "call_vor_61_minuten");
  await melde(umgebung.srv, "call_vor_59_minuten");
  await umgebung.sql(ABLAGE_ALTER_SQL, [pruefsumme("call_vor_61_minuten"), 61]);
  await umgebung.sql(ABLAGE_ALTER_SQL, [pruefsumme("call_vor_59_minuten"), 59]);

  assert.equal((await melde(umgebung.srv, "call_naechste_meldung")).status, 200);

  assert.deepEqual(
    { vor61Minuten: await abgelegt("call_vor_61_minuten"), vor59Minuten: await abgelegt("call_vor_59_minuten") },
    { vor61Minuten: 0, vor59Minuten: 1 },
  );
});

const REIHENFOLGEN = [
  { zuerst: "die Kennung", ablauf: ["kennung", "meldung"] },
  { zuerst: "die Meldung", ablauf: ["meldung", "kennung"] },
];

for (const { zuerst, ablauf } of REIHENFOLGEN)
  test(`Treffen Meldung und Gesprächskennung gleichzeitig auf zwei Servern ein, ${zuerst} zuerst, endet der Anruf einmal und der Kunde bekommt eine Benachrichtigung`, START, async (t) => {
    if (!postgresVorhanden()) return t.skip("kein Postgres");
    const anbieter = await starteAnbieter();
    t.after(() => anbieter.schliessen());
    const env = { ...umgebungFuer(anbieter), WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS: "60000" };
    await mitZweiHermesAufPostgres(t, { env }, async ({ a, b, db, sql, aenderungen }) => {
      await jederStartGiltAlsVersucht(sql);
      const callId = await anrufOhneGespeicherteKennung({ srv: a, sql, anbieter });
      const sperren = await sperrAenderungen(t, db.adresse);
      const antworten = [];
      const beginne = {
        kennung: () => anbieter.kennungHerausgeben(),
        meldung: () => antworten.push(melde(b, callId)),
      };

      await mitVerbindung(adminAdresse(db.adresse), async (sperrende) => {
        await sperrende.query("BEGIN");
        await sperrende.query(ABLAGE_SPERREN_SQL);
        for (const [index, schritt] of ablauf.entries()) {
          beginne[schritt]();
          await warteBis(t, { quellen: [sperren] }, async () => (await sql(WARTENDE_SQL)).rows[0].anzahl === index + 1);
        }
        await sperrende.query("COMMIT");
      });

      assert.equal((await antworten[0]).status, 200);
      await warteBis(t, { quellen: [aenderungen] }, () => kennungVerarbeitet({ srv: a, sql }, callId));
      assert.deepEqual(await kundeSieht(a, callId), ENDET_BESETZT);
    });
  });
