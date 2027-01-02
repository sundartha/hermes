import { test } from "node:test";
import assert from "node:assert/strict";

import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const A = "t_fw_a";
const B = "t_fw_b";
const LEASE_MS = 60_000;
const MINUTE_MS = 60_000;
const SEKUNDE_MS = 1000;
const STANDARD_S = 7200;
const NEUN_STUNDEN_MS = 9 * 60 * MINUTE_MS;
const ANFRAGE = { art: "hoechstdauer", limitJeMandant: 10, leaseMs: LEASE_MS };

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);

const kontext = (tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);

for (const id of [A, B]) {
  await kontext(id);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
}

async function anruf(tenantId, id, { status = "active", abgehoben = null } = {}) {
  await kontext(tenantId);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at)
     VALUES ($1, $2, $3, 'outbound', 'active', now()::text, $4)`,
    [id, tenantId, `tok_${id}`, abgehoben],
  );
  if (status !== "active") await db.query("UPDATE call SET status = $2 WHERE id = $1", [id, status]);
}

const fristVon = async (tenantId, id) => {
  await kontext(tenantId);
  const { rows } = await db.query("SELECT faellig_um AS f FROM anruf_frist WHERE call_id = $1 AND art = 'hoechstdauer'", [id]);
  return rows[0]?.f ?? null;
};

const ids = (treffer) => treffer.map((eintrag) => eintrag.callId);

test("Frist schreiben: ein beendeter Anruf und der Anruf eines anderen Mandanten bleiben unveraendert", async () => {
  await anruf(A, "s_beendet", { status: "completed" });
  await anruf(B, "s_fremd");
  const faelligAt = "2031-05-06T07:08:09.000Z";
  await speicher.setzeHoechstdauerFrist({ callId: "s_beendet", tenantId: A, faelligAt });
  await speicher.setzeHoechstdauerFrist({ callId: "s_fremd", tenantId: A, faelligAt });
  assert.equal(await fristVon(A, "s_beendet"), null);
  assert.equal(await fristVon(B, "s_fremd"), null);
});

test("Frist schreiben: ein Schreibfehler wirft und laesst keinen Mandanten-Kontext in der Sitzung stehen", async () => {
  await anruf(A, "s_fehler");
  await db.exec(`CREATE FUNCTION fw_fehler() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'schreiben verweigert'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER fw_fehler BEFORE UPDATE ON call FOR EACH ROW WHEN (NEW.id = 's_fehler') EXECUTE FUNCTION fw_fehler();`);
  await assert.rejects(
    speicher.setzeHoechstdauerFrist({ callId: "s_fehler", tenantId: A, faelligAt: "2031-05-06T07:08:09.000Z" }),
    /schreiben verweigert/,
  );
  await db.exec("DROP TRIGGER fw_fehler ON call");
  await kontext("");
  const { rows } = await db.query("SELECT current_setting('app.current_tenant', true) AS k");
  assert.ok(!rows[0].k);
});

test("Lässt sich die Frist für die Höchstdauer nicht eintragen, behält der Anruf seine bisherige Höchstdauer, damit beide zusammenpassen", async () => {
  await anruf(A, "s_ohne_frist");
  await db.query("UPDATE call SET max_duration_s = 600 WHERE id = 's_ohne_frist'");
  await db.exec(`CREATE FUNCTION frist_ablehnen() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Frist abgelehnt'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER frist_ablehnen BEFORE INSERT ON anruf_frist FOR EACH ROW WHEN (NEW.call_id = 's_ohne_frist') EXECUTE FUNCTION frist_ablehnen();`);

  await assert.rejects(
    speicher.setzeHoechstdauerFrist({ callId: "s_ohne_frist", tenantId: A, faelligAt: "2031-05-06T07:08:09.000Z", maxDurationS: 300 }),
    /Frist abgelehnt/,
  );

  await kontext(A);
  const { rows } = await db.query("SELECT max_duration_s FROM call WHERE id = 's_ohne_frist'");
  assert.deepEqual(rows, [{ max_duration_s: 600 }]);
});

test("Altzeile: der Abhebe-Zeitstempel wird als Zeitpunkt gelesen, nicht als Text, auch mit Zeitzonen-Versatz", async () => {
  const abgehobenVor = (STANDARD_S + 60) * SEKUNDE_MS;
  const versetzt = new Date(jetztMs() - abgehobenVor + NEUN_STUNDEN_MS).toISOString().replace("Z", "+09:00");
  await anruf(A, "alt_versatz_faellig", { abgehoben: versetzt });
  const jungVersetzt = new Date(jetztMs() - 60 * SEKUNDE_MS + NEUN_STUNDEN_MS).toISOString().replace("Z", "+09:00");
  await anruf(A, "alt_versatz_offen", { abgehoben: jungVersetzt });
  const treffer = ids(await speicher.faelligeFristen(ANFRAGE));
  assert.ok(treffer.includes("alt_versatz_faellig"));
  assert.ok(!treffer.includes("alt_versatz_offen"));
});
