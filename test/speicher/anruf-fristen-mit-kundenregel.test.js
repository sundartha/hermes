import assert from "node:assert/strict";
import { test } from "node:test";

import pg from "pg";

import { adminAdresse } from "../anrufe/hermes-mit-postgres.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { verlangeEingestelltenKunden } from "../gemeinsam/kundenregel.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { ROOT } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const LEASE_MS = 60_000;
const SOFORT_ABGELAUFEN_MS = 1;

const INSTANZ_SKRIPT = `const speicher = await import("./src/store/eingang.js");
await speicher.oeffneSpeicher();
const { art, leaseMs } = JSON.parse(process.env.ANFRAGE);
const treffer = await speicher.faelligeFristen({ art, limitJeMandant: 10, leaseMs });
process.stdout.write("ERGEBNIS:" + JSON.stringify(treffer));
process.exit(0);`;

async function instanzHolt(adresse, { art, leaseMs = LEASE_MS }) {
  const { status, stdout, ausgabe } = await skriptLauf("Abfrage fälliger Fristen", [process.execPath, "--input-type=module", "-e", INSTANZ_SKRIPT], {
    cwd: ROOT,
    env: kindUmgebung({ NODE_ENV: "test", ANFRAGE: JSON.stringify({ art, leaseMs }), ...pgSpeicherUmgebung(adresse) }),
  });
  assert.equal(status, 0, ausgabe);
  const treffer = JSON.parse(stdout.split("ERGEBNIS:").at(-1));
  return treffer.map(({ callId, tenantId, versuche }) => ({ callId, tenantId, versuche }));
}

const jeAnruf = (treffer) => treffer.toSorted((a, b) => a.callId.localeCompare(b.callId));

async function datenbankMitStrengerRegel(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  assert.deepEqual(await instanzHolt(db.adresse, { art: "hoechstdauer" }), [], "Vorbedingung: Hermes hat die Tabellen angelegt");
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  verwaltung.on("error", () => {});
  await verwaltung.connect();
  t.after(() => verwaltung.end().catch(() => {}));
  const sql = (text, werte) => verwaltung.query(text, werte);
  await verlangeEingestelltenKunden(sql, ["anruf_frist"]);
  return { adresse: db.adresse, sql };
}

const NUR_LESEN_ERLAUBEN_SQL = "LOCK TABLE anruf_frist IN EXCLUSIVE MODE";
const KUNDE_SQL = "INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
  VALUES ($1, $2, 'token-' || $1, 'outbound', 'active', now()::text)`;

async function faelligeFrist(sql, { callId, tenantId, art }) {
  await sql("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  await sql(KUNDE_SQL, [tenantId]);
  await sql(ANRUF_SQL, [callId, tenantId]);
  await setzeFrist(sql, { callId, art, inZeit: "-1 minute" });
}

async function nachDemLesenAngehalten(t, { adresse, sql }, { instanzen, inzwischen = async () => {} }) {
  const sperren = await sperrAenderungen(t, adresse);
  const alleWartenAufDasBeanspruchen = async () => {
    const { sitzungen } = await sperren.lesen();
    return sitzungen.filter(({ wartet }) => wartet).length === instanzen;
  };
  await sql("BEGIN");
  await sql(NUR_LESEN_ERLAUBEN_SQL);
  const laeufe = Promise.all(Array.from({ length: instanzen }, () => instanzHolt(adresse, { art: "hoechstdauer" })));
  await Promise.race([laeufe, warteBis(t, { quellen: [sperren] }, alleWartenAufDasBeanspruchen)]);
  await inzwischen();
  await sql("COMMIT");
  return (await laeufe).flat();
}

test("Haben zwei Instanzen dieselben fälligen Fristen zweier Kunden schon gelesen, bekommt jede Frist genau eine von beiden, und bis zum Ende der Lease keine weitere", GRENZE, async (t) => {
  const db = await datenbankMitStrengerRegel(t);
  if (!db) return;
  const { adresse, sql } = db;
  await faelligeFrist(sql, { callId: "call_a", tenantId: "t_kunde_a", art: "hoechstdauer" });
  await faelligeFrist(sql, { callId: "call_b", tenantId: "t_kunde_b", art: "hoechstdauer" });

  const beansprucht = await nachDemLesenAngehalten(t, db, { instanzen: 2 });

  assert.deepEqual(jeAnruf(beansprucht), [
    { callId: "call_a", tenantId: "t_kunde_a", versuche: 1 },
    { callId: "call_b", tenantId: "t_kunde_b", versuche: 1 },
  ]);
  assert.deepEqual(await instanzHolt(adresse, { art: "hoechstdauer" }), [], "die Lease läuft noch");
});

for (const { fall, aenderung } of [
  { fall: "holt eine andere Instanz die Frist eines Anrufs", aenderung: "lease_bis = now() + interval '1 minute', versuche = 1" },
  { fall: "rückt die Frist eines Anrufs in die Zukunft", aenderung: "faellig_um = now() + interval '1 hour'" },
])
  test(`Zwischen Lesen und Beanspruchen ${fall}: Diese Instanz bekommt nur noch die Frist des anderen Kunden`, GRENZE, async (t) => {
    const db = await datenbankMitStrengerRegel(t);
    if (!db) return;
    await faelligeFrist(db.sql, { callId: "call_a", tenantId: "t_kunde_a", art: "hoechstdauer" });
    await faelligeFrist(db.sql, { callId: "call_b", tenantId: "t_kunde_b", art: "hoechstdauer" });

    const beansprucht = await nachDemLesenAngehalten(t, db, {
      instanzen: 1,
      inzwischen: () => db.sql(`UPDATE anruf_frist SET ${aenderung} WHERE call_id = 'call_a' AND art = 'hoechstdauer'`),
    });

    assert.deepEqual(beansprucht, [{ callId: "call_b", tenantId: "t_kunde_b", versuche: 1 }]);
  });

for (const { art, anfrage } of [
  { art: "hoechstdauer", anfrage: "hoechstdauer" },
  { art: "klingel", anfrage: "vorspann" },
])
  test(`Stirbt eine Instanz mit einer geholten Frist (${art}), bekommt die andere sie nach Ablauf der Lease als zweiten Versuch`, GRENZE, async (t) => {
    const db = await datenbankMitStrengerRegel(t);
    if (!db) return;
    await faelligeFrist(db.sql, { callId: "call_a", tenantId: "t_kunde_a", art });
    const gestorben = await instanzHolt(db.adresse, { art: anfrage, leaseMs: SOFORT_ABGELAUFEN_MS });
    assert.deepEqual(gestorben, [{ callId: "call_a", tenantId: "t_kunde_a", versuche: 1 }], "die erste Instanz holt die Frist");

    const andere = await instanzHolt(db.adresse, { art: anfrage });

    assert.deepEqual(andere, [{ callId: "call_a", tenantId: "t_kunde_a", versuche: 2 }]);
  });
