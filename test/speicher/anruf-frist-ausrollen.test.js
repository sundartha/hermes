import assert from "node:assert/strict";
import { before, test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const A = "t_afr_a";
const B = "t_afr_b";
const NAMENSENDE = "_anruf_frist";
const MS_JE_S = 1000;
const MS_JE_MIN = 60 * MS_JE_S;
const DAUER_S = 300;
const LEASE_MS = 60_000;
const LIMIT = 50;
Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { pgliteAlsRolleOhneSuperuser, schemaMitStartdatenAnlegen } = await import("../pg-helpers.js");
const { poolAufPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await pgliteAlsRolleOhneSuperuser();
poolAufPglite(db);
const speicher = await import("../../src/store.js").then(oeffneSpeicherAn);

const { rows: [{ jetzt }] } = await db.query("SELECT now() AS jetzt");
const JETZT = jetzt.getTime();
const iso = (abstandMs) => new Date(JETZT + abstandMs).toISOString();
const BEGONNEN = iso(-12 * MS_JE_MIN);
const ABGEHOBEN = iso(-10 * MS_JE_MIN);
const EXPLIZIT = iso(-1 * MS_JE_MIN);
const GELD_EXPLIZIT = iso(-2 * MS_JE_MIN);
const ABFRAGE = iso(5 * MS_JE_MIN);
const UEBERGABE = iso(-3 * MS_JE_MIN);
const KLINGEL = iso(-4 * MS_JE_MIN);
const WIEDERGABE = iso(7 * MS_JE_MIN);
const LEASE = iso(30 * MS_JE_S);
const LEASE_ABGELAUFEN = iso(-30 * MS_JE_S);

const kontext = (tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);

async function anrufAlterFassung(tenantId, spalten) {
  const werte = { stream_token: `tok_${spalten.id}`, direction: "outbound", status: "active", started_at: BEGONNEN, tenant_id: tenantId, ...spalten };
  const namen = Object.keys(werte);
  await kontext(tenantId);
  await db.query(
    `INSERT INTO call (${namen.join(", ")}) VALUES (${namen.map((_, index) => `$${index + 1}`).join(", ")})`,
    Object.values(werte),
  );
}

async function vorspannAlterFassung(tenantId, spalten) {
  const werte = { token: `tok_${spalten.call_id}`, text: "Hallo", expires_at: iso(60 * MS_JE_MIN), tenant_id: tenantId, ...spalten };
  const namen = Object.keys(werte);
  await kontext(tenantId);
  await db.query(
    `INSERT INTO vorspann_zustand (${namen.join(", ")}) VALUES (${namen.map((_, index) => `$${index + 1}`).join(", ")})`,
    Object.values(werte),
  );
}

before(async () => {
  for (const id of [A, B]) {
    await kontext(id);
    await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
  }
  await anrufAlterFassung(A, {
    id: "c_afr_explizit",
    answered_at: ABGEHOBEN,
    max_duration_s: DAUER_S,
    frist_hoechstdauer_at: EXPLIZIT,
    frist_lease_bis: LEASE,
    frist_versuche: 2,
    instanz: "instanz_afr_alt",
  });
  await anrufAlterFassung(A, { id: "c_afr_standard", answered_at: ABGEHOBEN, max_duration_s: DAUER_S, instanz: "instanz_afr_alt" });
  await anrufAlterFassung(B, {
    id: "c_afr_ohne_dauer",
    answered_at: ABGEHOBEN,
    frist_geld_at: GELD_EXPLIZIT,
    frist_geld_lease_bis: LEASE_ABGELAUFEN,
    frist_geld_versuche: 1,
    instanz: "instanz_afr_b",
  });
  await anrufAlterFassung(A, {
    id: "c_afr_klingelt",
    frist_abfrage_at: ABFRAGE,
    frist_abfrage_lease_bis: LEASE,
    frist_abfrage_versuche: 1,
    frist_uebergabe_at: UEBERGABE,
    instanz: "instanz_afr_alt",
  });
  await anrufAlterFassung(A, { id: "c_afr_kaputt", answered_at: "kein-zeitpunkt", max_duration_s: DAUER_S });
  await anrufAlterFassung(A, {
    id: "c_afr_fertig",
    status: "completed",
    answered_at: ABGEHOBEN,
    ended_at: iso(-MS_JE_MIN),
    frist_abfrage_at: ABFRAGE,
    frist_uebergabe_at: UEBERGABE,
  });
  await vorspannAlterFassung(A, { call_id: "c_afr_klingelt", frist_klingel_at: KLINGEL, frist_klingel_lease_bis: LEASE, frist_klingel_versuche: 1 });
  await vorspannAlterFassung(A, { call_id: "c_afr_noch_ohne_anruf", frist_wiedergabe_at: WIEDERGABE });
  await vorspannAlterFassung(A, { call_id: "c_afr_fertig", frist_el_bein_at: KLINGEL });
  await vorspannAlterFassung(B, { call_id: "c_afr_ohne_dauer" });

  await db.query("DELETE FROM anruf_frist");
  const { rows: eigene } = await db.query("SELECT name FROM schema_migrations WHERE right(name, length($1)) = $1", [NAMENSENDE]);
  assert.equal(eigene.length, 1, `erwartet: genau eine Migration mit dem Namen <nummer>${NAMENSENDE}`);
  await db.query("DELETE FROM schema_migrations WHERE name = $1", [eigene[0].name]);
  await schemaMitStartdatenAnlegen(db);
});

const ms = (wert) => (wert === null ? null : new Date(wert).getTime());

async function fristen(bedingung = "true", werte = []) {
  const { rows } = await db.query(
    `SELECT call_id, art, tenant_id, faellig_um, lease_bis, versuche::int AS versuche, instanz
       FROM anruf_frist WHERE call_id LIKE 'c_afr_%' AND ${bedingung} ORDER BY call_id, art`,
    werte,
  );
  return rows.map((zeile) => ({ ...zeile, faellig_um: ms(zeile.faellig_um), lease_bis: ms(zeile.lease_bis) }));
}

const erwartet = ({ callId, art, tenantId, faellig, lease = null, versuche = 0, instanz = null }) => ({
  call_id: callId,
  art,
  tenant_id: tenantId,
  faellig_um: Date.parse(faellig),
  lease_bis: lease === null ? null : Date.parse(lease),
  versuche,
  instanz,
});

const VORSPANN = ["klingel", "wiedergabe", "elBein"];

test("Kriterium 7: nach der Migration auf eine Datenbank mit Stand 0053 steht jede Frist laufender Anrufe mit demselben Zeitpunkt, derselben Lease und denselben Versuchen in anruf_frist", async () => {
  const hoechstdauer = (faellig) => new Date(Date.parse(faellig) + DAUER_S * MS_JE_S).toISOString();
  const ohneDauer = new Date(Date.parse(ABGEHOBEN) + speicher.ELEVENLABS_HOECHSTDAUER_S * MS_JE_S).toISOString();
  const anrufFristen = await fristen("art NOT IN ('beginn', 'klingel', 'wiedergabe', 'elBein') AND call_id <> 'c_afr_kaputt'");
  assert.deepEqual(anrufFristen, [
    erwartet({ callId: "c_afr_explizit", art: "geld", tenantId: A, faellig: ABGEHOBEN, instanz: "instanz_afr_alt" }),
    erwartet({ callId: "c_afr_explizit", art: "hoechstdauer", tenantId: A, faellig: EXPLIZIT, lease: LEASE, versuche: 2, instanz: "instanz_afr_alt" }),
    erwartet({ callId: "c_afr_klingelt", art: "abfrage", tenantId: A, faellig: ABFRAGE, lease: LEASE, versuche: 1, instanz: "instanz_afr_alt" }),
    erwartet({ callId: "c_afr_klingelt", art: "uebergabe", tenantId: A, faellig: UEBERGABE, instanz: "instanz_afr_alt" }),
    erwartet({ callId: "c_afr_ohne_dauer", art: "geld", tenantId: B, faellig: GELD_EXPLIZIT, lease: LEASE_ABGELAUFEN, versuche: 1, instanz: "instanz_afr_b" }),
    erwartet({ callId: "c_afr_ohne_dauer", art: "hoechstdauer", tenantId: B, faellig: ohneDauer, instanz: "instanz_afr_b" }),
    erwartet({ callId: "c_afr_standard", art: "geld", tenantId: A, faellig: ABGEHOBEN, instanz: "instanz_afr_alt" }),
    erwartet({ callId: "c_afr_standard", art: "hoechstdauer", tenantId: A, faellig: hoechstdauer(ABGEHOBEN), instanz: "instanz_afr_alt" }),
  ]);
});

test("Kriterium 7: Vorspann-Fristen mit gesetztem Zeitpunkt werden uebernommen, auch ohne Anrufzeile, aber nicht fuer beendete Anrufe", async () => {
  const ohneInstanz = (zeile) => ({ call_id: zeile.call_id, art: zeile.art, tenant_id: zeile.tenant_id, faellig_um: zeile.faellig_um, lease_bis: zeile.lease_bis, versuche: zeile.versuche });
  const vorspann = (await fristen("art = ANY($1)", [VORSPANN])).map(ohneInstanz);
  assert.deepEqual(vorspann, [
    ohneInstanz(erwartet({ callId: "c_afr_klingelt", art: "klingel", tenantId: A, faellig: KLINGEL, lease: LEASE, versuche: 1 })),
    ohneInstanz(erwartet({ callId: "c_afr_noch_ohne_anruf", art: "wiedergabe", tenantId: A, faellig: WIEDERGABE })),
  ]);
});

test("Kriterium 6: nach der Migration hat jeder aktive Anruf eine Zeile beginn mit Abheben, sonst Beginn, beendete Anrufe haben keine Zeile", async () => {
  const beginn = (await fristen("art = 'beginn' AND call_id <> 'c_afr_kaputt'")).map((zeile) => [zeile.call_id, zeile.faellig_um]);
  assert.deepEqual(beginn, [
    ["c_afr_explizit", Date.parse(ABGEHOBEN)],
    ["c_afr_klingelt", Date.parse(BEGONNEN)],
    ["c_afr_ohne_dauer", Date.parse(ABGEHOBEN)],
    ["c_afr_standard", Date.parse(ABGEHOBEN)],
  ]);
  assert.deepEqual(await fristen("call_id = 'c_afr_fertig'"), []);
});

test("Kriterium 3: ein nicht lesbarer Abhebezeitpunkt macht Hoechstdauer und Geld nach der Migration sofort faellig", async () => {
  const faellig = await fristen("call_id = 'c_afr_kaputt' AND art IN ('hoechstdauer', 'geld') AND faellig_um <= now()");
  assert.deepEqual(faellig.map((zeile) => zeile.art), ["geld", "hoechstdauer"]);
});

const ALTE_FASSUNG_HOLT_GELD =
  "UPDATE call SET frist_geld_lease_bis = now() + $2 * interval '1 millisecond', frist_geld_versuche = frist_geld_versuche + 1 WHERE id = $1";

test("Kriterium 7: holt die alte Fassung nach der Migration faellige Fristen, stehen Lease und Versuche gleich in anruf_frist, und die neue Fassung holt die Frist waehrend dieser Lease nicht", async () => {
  await kontext(B);
  await db.query(ALTE_FASSUNG_HOLT_GELD, ["c_afr_ohne_dauer", LEASE_MS]);
  const alt = (await db.query("SELECT frist_geld_lease_bis AS lease, frist_geld_versuche::int AS versuche FROM call WHERE id = 'c_afr_ohne_dauer'")).rows[0];
  const [neu] = await fristen("call_id = 'c_afr_ohne_dauer' AND art = 'geld'");
  assert.equal(neu.versuche, 2);
  assert.deepEqual([neu.lease_bis, neu.versuche], [ms(alt.lease), alt.versuche]);
  assert.equal(neu.faellig_um, Date.parse(GELD_EXPLIZIT));
  const geholt = await speicher.faelligeFristen({ art: "geld", limitJeMandant: LIMIT, leaseMs: LEASE_MS });
  assert.deepEqual(
    geholt.map((eintrag) => eintrag.callId).filter((id) => id.startsWith("c_afr_")).sort(),
    ["c_afr_explizit", "c_afr_kaputt", "c_afr_standard"],
    "die Frist unter der Lease der alten Fassung holt die neue nicht, alle anderen faelligen schon",
  );
});
