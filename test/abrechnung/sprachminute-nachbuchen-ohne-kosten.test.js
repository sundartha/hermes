import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import pg from "pg";

import { starteAnrufstartAttrappe } from "../anrufe/elevenlabs-anrufstart-attrappe.js";
import { postgresAenderungen, starteAnAnbieter } from "../anrufe/hermes-mit-postgres.js";
import { POSTGRES_VARIABLE, mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import {
  JETZT,
  KEINE_CENT,
  MANDANT_A,
  MINUTEN,
  MS_JE_MINUTE,
  abzugMit,
  instanz,
  minutenEreignis,
  offenerAnruf,
  zahlungsUmgebung,
} from "./nachbuchlauf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const AUSSERHALB_STUNDEN = 73;
const UHR = pathToFileURL("test/abrechnung/nachbuchlauf-uhr.js").href;
const CALL_ID = "call_ohne_kosten_zwei_instanzen";
const BEENDEN_SQL = (callId, ende) => `SELECT set_config('app.current_tenant', '${MANDANT_A}', false);
  UPDATE call SET status = 'completed', ended_at = '${ende}' WHERE id = '${callId}'`;
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
    started_at, answered_at, ended_at, max_duration_s, provider, estimated_cost_cents)
  VALUES ($1, $2, 'tok_ohne_kosten', 'outbound', 'completed', '+4915112345678', '+4915199999999', 'Test',
    $3, $3, $4, 600, 'telnyx', NULL)`;
const NUTZUNG_SQL = `INSERT INTO usage (tenant_id, spend_month_cost_cents) VALUES ($1, 0)
  ON CONFLICT (tenant_id) DO NOTHING`;
const WARTENDE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'INSERT INTO usage_event%'`;
const EREIGNISSE_SQL = `SELECT id, kind, call_id, quantity::int AS quantity, cost_cents::int AS cost_cents, occurred_at
  FROM usage_event WHERE call_id = $1 ORDER BY id`;
const STAND_SQL = `SELECT c.billed_at IS NOT NULL AS abgerechnet, c.estimated_cost_cents::int AS kosten, u.spend_month_cost_cents::int AS cent
  FROM call c JOIN usage u ON u.tenant_id = c.tenant_id WHERE c.id = $1`;

async function unberuehrt(hermes, anruf) {
  assert.deepEqual(await hermes.ereignisse(anruf), []);
  const zeile = await hermes.anrufZeile(anruf);
  assert.equal(zeile.abgerechnet, false);
  assert.equal(zeile.kosten, null);
}

async function nachgebucht(t, hermes, anruf) {
  await hermes.abgerechnet(t, anruf);
  assert.deepEqual(await hermes.ereignisse(anruf), [minutenEreignis(anruf)]);
  assert.equal((await hermes.anrufZeile(anruf)).kosten, null, "am Anruf steht keine Cent-Schätzung");
}

test("Der Start bucht einen beendeten Anruf ohne Kosten im Fenster nach: Ereignis zum Abheben, keine Cent-Schätzung in usage und auf dem Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(({ speicher }) => offenerAnruf(speicher));
  const hermes = await instanz(t, lauf);

  await nachgebucht(t, hermes, lauf.anrufe);

  assert.equal(await hermes.nutzung(MANDANT_A), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
});

test("Der Sweep-Takt bucht einen nach dem Start beendeten Anruf ohne Kosten nach, ein weiterer Takt bucht nichts mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(({ speicher }) => offenerAnruf(speicher, { beendet: false }));
  const anruf = lauf.anrufe;
  const hermes = await instanz(t, lauf);
  await unberuehrt(hermes, anruf);
  await hermes.fuehreAus(BEENDEN_SQL(anruf.callId, anruf.ende));
  await unberuehrt(hermes, anruf);

  hermes.takt();

  await nachgebucht(t, hermes, { ...anruf });
  hermes.takt();
  assert.deepEqual(await hermes.ereignisse(anruf), [minutenEreignis(anruf)]);
  assert.equal(await hermes.nutzung(MANDANT_A), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
});

test("Außerhalb des Fensters, laufend und ohne Dauer bleibt ein Anruf ohne Kosten unberührt, im Fenster wird er ohne Cent-Schätzung nachgebucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(async ({ speicher }) => {
    const ausserhalb = await offenerAnruf(speicher, { endeVorStunden: AUSSERHALB_STUNDEN });
    const laufend = await offenerAnruf(speicher, { endeVorStunden: 0, beendet: false });
    const ohneDauer = await offenerAnruf(speicher, { dauerMinuten: 0 });
    await speicher.drainFlushes();
    return { ausserhalb, laufend, ohneDauer, innerhalb: await offenerAnruf(speicher) };
  });
  const { ausserhalb, laufend, ohneDauer, innerhalb } = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await nachgebucht(t, hermes, innerhalb);
  await unberuehrt(hermes, ausserhalb);
  await unberuehrt(hermes, laufend);
  await unberuehrt(hermes, ohneDauer);
  assert.equal(await hermes.nutzung(MANDANT_A), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
});

async function gleichzeitigNachbuchen({ t, aenderungen, sperren, starte, verwaltung, sperre }) {
  await sperre.query("BEGIN; LOCK TABLE usage_event IN SHARE MODE");
  const instanzen = await Promise.all([starte(), starte()]);
  const ersteZeile = async (sql, werte) => (await verwaltung.query(sql, werte)).rows[0];
  const wartende = async () => (await ersteZeile(WARTENDE_SQL)).anzahl;
  try {
    await warteBis(t, { quellen: [sperren] }, async () => Boolean(await sperren.lesen()) && (await wartende()) >= 1);
    await sperre.query("COMMIT");
    const abgerechnet = async () => (await ersteZeile(STAND_SQL, [CALL_ID])).abgerechnet;
    await warteBis(t, { quellen: [aenderungen] }, abgerechnet);
    await warteBis(t, { quellen: [sperren] }, async () => Boolean(await sperren.lesen()) && (await wartende()) === 0);
  } finally {
    await sperre.query("ROLLBACK");
    await Promise.all(instanzen.map((eine) => eine.stop()));
  }
  return instanzen.map((eine) => eine.stdout);
}

test(
  "Zwei Instanzen auf derselben Datenbank buchen einen Anruf ohne Kosten gleichzeitig genau einmal nach",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    const anbieter = await starteAnrufstartAttrappe({ t });
    t.after(() => anbieter.schliessen());
    const umgebung = zahlungsUmgebung({ NODE_OPTIONS: `--import=${UHR}`, NACHBUCHLAUF_JETZT: JETZT });
    const starte = () => starteAnAnbieter({ ...db, t }, anbieter, umgebung);
    await (await starte()).stop();
    const url = new URL(process.env[POSTGRES_VARIABLE]);
    url.pathname = new URL(db.adresse).pathname;
    await mitVerbindung(url.href, async (verwaltung) => {
      const beginn = new Date(Date.parse(JETZT) - MINUTEN * MS_JE_MINUTE).toISOString();
      await verwaltung.query(NUTZUNG_SQL, [BOOTSTRAP_TENANT_ID]);
      await verwaltung.query(ANRUF_SQL, [CALL_ID, BOOTSTRAP_TENANT_ID, beginn, JETZT]);
      const aenderungen = await postgresAenderungen(t, db.adresse);
      const sperren = await sperrAenderungen(t, db.adresse);
      const sperre = new pg.Client({ connectionString: url.href });
      await sperre.connect();
      let ausgaben;
      try {
        ausgaben = await gleichzeitigNachbuchen({ t, aenderungen, sperren, starte, verwaltung, sperre });
      } finally {
        await sperre.end();
      }

      assert.deepEqual((await verwaltung.query(EREIGNISSE_SQL, [CALL_ID])).rows, [minutenEreignis({ callId: CALL_ID, angenommen: beginn })]);
      assert.deepEqual((await verwaltung.query(STAND_SQL, [CALL_ID])).rows, [{ abgerechnet: true, kosten: null, cent: KEINE_CENT }]);
      for (const ausgabe of ausgaben) assert.doesNotMatch(ausgabe, /\[billing\] nachbuchen:/);
    });
  },
);
