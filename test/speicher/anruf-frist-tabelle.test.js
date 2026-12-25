import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const A = "t_af_a";
const B = "t_af_b";
const ZIEL = "+4915112340001";
const ABSENDER = "+15005550006";
const LEASE_MS = 60_000;
const VERGANGEN = "2020-01-01T00:00:00.000Z";
const SPAETER = "2020-01-01T00:05:00.000Z";
const ZUKUNFT = "2099-01-01T00:00:00.000Z";
const DAUER_S = 300;
const MS_JE_S = 1000;
const ARTEN = ["abfrage", "beginn", "elBein", "geld", "hoechstdauer", "klingel", "uebergabe", "wiedergabe"];
const SPALTEN = ["art", "call_id", "faellig_um", "instanz", "lease_bis", "lebte_um", "nachfrage_um", "tenant_id", "versuche"];
const ALTE_SPALTEN = {
  hoechstdauer: ["frist_hoechstdauer_at", "frist_lease_bis", "frist_versuche"],
  geld: ["frist_geld_at", "frist_geld_lease_bis", "frist_geld_versuche"],
  abfrage: ["frist_abfrage_at", "frist_abfrage_lease_bis", "frist_abfrage_versuche"],
  uebergabe: ["frist_uebergabe_at", "frist_uebergabe_lease_bis", "frist_uebergabe_versuche"],
  klingel: ["frist_klingel_at", "frist_klingel_lease_bis", "frist_klingel_versuche"],
};

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { pgliteAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await pgliteAlsRolleOhneSuperuser();
poolAufPglite(db);
const speicher = await import("../../src/store.js").then(oeffneSpeicherAn);

const kontext = (tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);

for (const id of [A, B]) {
  await kontext(id);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
}

const ms = (wert) => (wert === null ? null : new Date(wert).getTime());

async function fristen(callId) {
  const { rows } = await db.query(
    "SELECT art, tenant_id, faellig_um, lease_bis, versuche::int AS versuche, instanz FROM anruf_frist WHERE call_id = $1 ORDER BY art",
    [callId],
  );
  return rows;
}
const arten = async (callId) => (await fristen(callId)).map((zeile) => zeile.art);
const frist = async (callId, art) => (await fristen(callId)).find((zeile) => zeile.art === art);

async function anrufZeile(tenantId, callId) {
  await kontext(tenantId);
  return (await db.query("SELECT * FROM call WHERE id = $1", [callId])).rows[0];
}

async function angelegterAnruf(tenantId = A, eingabe = {}) {
  const call = speicher.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Termin", tenantId, ...eingabe });
  await speicher.persistCall(call.id);
  return call.id;
}

async function abgehobenerAnruf(tenantId = A, eingabe = {}) {
  const callId = await angelegterAnruf(tenantId, eingabe);
  await speicher.markAnswered(callId);
  return callId;
}

async function vorspannAnlegen(tenantId, callId) {
  await speicher.vorspannZustand.anlegen({ tenantId, callId, token: `tok_${callId}`, text: "Hallo", ttlMs: LEASE_MS });
}

async function gleichDenAltenSpalten(callId, art, tenantId = A) {
  const zeile = await frist(callId, art);
  const [at, lease, versuche] = ALTE_SPALTEN[art];
  await kontext(tenantId);
  const tabelle = art === "klingel" ? "vorspann_zustand WHERE call_id = $1" : "call WHERE id = $1";
  const alt = (await db.query(`SELECT ${at} AS at, ${lease} AS lease, ${versuche}::int AS versuche FROM ${tabelle}`, [callId])).rows[0];
  assert.ok(zeile, `Zeile ${art} fuer ${callId} fehlt in anruf_frist`);
  if (alt.at !== null) assert.equal(ms(zeile.faellig_um), ms(alt.at), `${art}: faellig_um`);
  assert.equal(ms(zeile.lease_bis), ms(alt.lease), `${art}: lease_bis`);
  assert.equal(zeile.versuche, alt.versuche, `${art}: versuche`);
  return zeile;
}

test("Kriterium 1: anruf_frist hat genau die neun Spalten, den Schluessel (call_id, art), nur die acht Fristarten und RLS mit FORCE und Policy", async () => {
  const { rows: spalten } = await db.query(
    `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_name = 'anruf_frist' ORDER BY column_name`,
  );
  assert.deepEqual(spalten.map((zeile) => zeile.column_name), SPALTEN);
  const spalte = Object.fromEntries(spalten.map((zeile) => [zeile.column_name, zeile]));
  assert.equal(spalte.faellig_um.data_type, "timestamp with time zone");
  assert.equal(spalte.faellig_um.is_nullable, "NO");
  assert.equal(spalte.lease_bis.data_type, "timestamp with time zone");
  assert.ok(["integer", "bigint"].includes(spalte.versuche.data_type), spalte.versuche.data_type);
  assert.equal(spalte.versuche.is_nullable, "NO");
  assert.match(String(spalte.versuche.column_default), /^0\b/);

  const { rows: schluessel } = await db.query(
    `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      WHERE i.indrelid = 'anruf_frist'::regclass AND i.indisprimary ORDER BY array_position(i.indkey, a.attnum)`,
  );
  assert.deepEqual(schluessel.map((zeile) => zeile.attname), ["call_id", "art"]);

  const { rows: schutz } = await db.query(
    `SELECT relrowsecurity, relforcerowsecurity, (SELECT count(*)::int FROM pg_policies WHERE tablename = 'anruf_frist') AS policies
      FROM pg_class WHERE relname = 'anruf_frist'`,
  );
  assert.deepEqual(schutz, [{ relrowsecurity: true, relforcerowsecurity: true, policies: 1 }]);

  for (const art of ARTEN) {
    await db.query("INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um) VALUES ('c_af_arten', $1, $2, now())", [art, A]);
  }
  await assert.rejects(
    db.query("INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um) VALUES ('c_af_arten', 'reserve', $1, now())", [A]),
  );
  assert.deepEqual(await arten("c_af_arten"), ARTEN);
  await db.query("DELETE FROM anruf_frist WHERE call_id = 'c_af_arten'");
});

test("Kriterium 1: dieselbe Frist zweimal gesetzt ergibt je Anruf und Art weiter genau eine Zeile", async () => {
  const callId = await abgehobenerAnruf();
  await vorspannAnlegen(A, callId);
  for (const faelligAt of [ZUKUNFT, SPAETER]) {
    await speicher.setzeHoechstdauerFrist({ callId, tenantId: A, faelligAt });
    await speicher.setzeGeldFrist({ callId, tenantId: A, faelligAt });
    await speicher.setzeAbfrageFrist({ callId, tenantId: A, faelligAt });
    await speicher.setzeUebergabeFrist({ callId, tenantId: A, faelligAt });
    await speicher.setzeVorspannFrist({ tenantId: A, callId, frist: "klingel", faelligAt });
  }
  assert.deepEqual(await arten(callId), ["abfrage", "beginn", "geld", "hoechstdauer", "klingel", "uebergabe"]);
});

test("Kriterium 6: ein angelegter, noch nicht abgehobener Anruf hat nur die Zeile beginn mit seinem Beginn, keine Hoechstdauer", async () => {
  const callId = await angelegterAnruf(A, { maxDurationS: DAUER_S });
  const zeile = await anrufZeile(A, callId);
  assert.deepEqual(await arten(callId), ["beginn"]);
  const beginn = await frist(callId, "beginn");
  assert.equal(ms(beginn.faellig_um), Date.parse(zeile.started_at));
  assert.equal(beginn.tenant_id, A);
  assert.equal(beginn.instanz, zeile.instanz);
});

test("Kriterium 6: beim Abheben bekommt der Anruf Hoechstdauer = Abheben + max_duration_s, Geld = Abheben und Beginn = Abheben", async () => {
  const callId = await abgehobenerAnruf(A, { maxDurationS: DAUER_S });
  const zeile = await anrufZeile(A, callId);
  const abgehoben = Date.parse(zeile.answered_at);
  assert.ok(Number.isFinite(abgehoben));
  assert.deepEqual(await arten(callId), ["beginn", "geld", "hoechstdauer"]);
  const hoechstdauer = await frist(callId, "hoechstdauer");
  assert.equal(ms(hoechstdauer.faellig_um), abgehoben + DAUER_S * MS_JE_S);
  assert.equal(hoechstdauer.lease_bis, null);
  assert.equal(hoechstdauer.versuche, 0);
  assert.equal(ms((await frist(callId, "geld")).faellig_um), abgehoben);
  assert.equal(ms((await frist(callId, "beginn")).faellig_um), abgehoben);
  for (const eintrag of await fristen(callId)) {
    assert.equal(eintrag.tenant_id, A);
    assert.equal(eintrag.instanz, zeile.instanz);
  }
});

test("Kriterium 3: ohne max_duration_s ist die Hoechstdauer Abheben + ELEVENLABS_HOECHSTDAUER_S", async () => {
  const callId = await abgehobenerAnruf(B);
  const abgehoben = Date.parse((await anrufZeile(B, callId)).answered_at);
  assert.equal(ms((await frist(callId, "hoechstdauer")).faellig_um), abgehoben + speicher.ELEVENLABS_HOECHSTDAUER_S * MS_JE_S);
  assert.equal((await frist(callId, "hoechstdauer")).tenant_id, B);
});

test("Kriterium 3: eine vor dem Abheben ausdruecklich gesetzte Hoechstdauer bleibt nach dem Abheben stehen", async () => {
  const callId = await angelegterAnruf(A, { maxDurationS: DAUER_S });
  await speicher.setzeHoechstdauerFrist({ callId, tenantId: A, faelligAt: ZUKUNFT });
  assert.equal(ms((await frist(callId, "hoechstdauer")).faellig_um), Date.parse(ZUKUNFT));
  await speicher.markAnswered(callId);
  assert.equal(ms((await frist(callId, "hoechstdauer")).faellig_um), Date.parse(ZUKUNFT));
  assert.equal(ms((await frist(callId, "geld")).faellig_um), Date.parse((await anrufZeile(A, callId)).answered_at));
});

test("Kriterium 3: ein nicht lesbarer Abhebezeitpunkt macht Hoechstdauer und Geld sofort faellig", async () => {
  const callId = await angelegterAnruf(A, { maxDurationS: DAUER_S });
  await kontext(A);
  await db.query("UPDATE call SET answered_at = 'kein-zeitpunkt' WHERE id = $1", [callId]);
  const { rows } = await db.query("SELECT art FROM anruf_frist WHERE call_id = $1 AND faellig_um <= now() ORDER BY art", [callId]);
  await db.query("DELETE FROM call WHERE id = $1", [callId]);
  assert.deepEqual(rows.map((zeile) => zeile.art).filter((art) => art !== "beginn"), ["geld", "hoechstdauer"]);
});

for (const status of ["completed", "failed", "cancelled"]) {
  test(`Kriterium 6: wechselt der Anruf auf ${status}, hat er keine Frist mehr, auch keine Vorspann-Frist`, async () => {
    const callId = await abgehobenerAnruf();
    await vorspannAnlegen(A, callId);
    await speicher.setzeAbfrageFrist({ callId, tenantId: A, faelligAt: ZUKUNFT });
    await speicher.setzeUebergabeFrist({ callId, tenantId: A, faelligAt: ZUKUNFT });
    await speicher.setzeVorspannFrist({ tenantId: A, callId, frist: "klingel", faelligAt: ZUKUNFT });
    assert.deepEqual(await arten(callId), ["abfrage", "beginn", "geld", "hoechstdauer", "klingel", "uebergabe"]);
    await speicher.endCallRecord(callId, status);
    assert.equal((await anrufZeile(A, callId)).status, status);
    assert.deepEqual(await fristen(callId), []);
  });
}

test("Kriterium 6: wird der Anruf geloescht, hat er keine Frist mehr", async () => {
  const callId = await abgehobenerAnruf();
  await vorspannAnlegen(A, callId);
  await speicher.setzeVorspannFrist({ tenantId: A, callId, frist: "wiedergabe", faelligAt: ZUKUNFT });
  assert.deepEqual(await arten(callId), ["beginn", "geld", "hoechstdauer", "wiedergabe"]);
  await kontext(A);
  await db.query("DELETE FROM call WHERE id = $1", [callId]);
  assert.deepEqual(await fristen(callId), []);
});

const VORSPANN_LOESCHEN = {
  loesche: (callId) => speicher.vorspannZustand.loesche({ tenantId: A, callId }),
  entnimm: (callId) => speicher.vorspannZustand.entnimm({ tenantId: A, callId }),
  raeumeAbgelaufene: async (callId) => {
    await kontext(A);
    await db.query("UPDATE vorspann_zustand SET expires_at = now() - interval '1 second' WHERE call_id = $1", [callId]);
    await speicher.vorspannZustand.raeumeAbgelaufene();
  },
};

for (const [weg, loeschen] of Object.entries(VORSPANN_LOESCHEN)) {
  test(`Kriterium 6: wird die Vorspann-Zeile ueber ${weg} geloescht, sind ihre Vorspann-Fristen weg, die Fristen des Anrufs bleiben`, async () => {
    const callId = await abgehobenerAnruf();
    await vorspannAnlegen(A, callId);
    for (const art of ["klingel", "wiedergabe", "elBein"]) {
      await speicher.setzeVorspannFrist({ tenantId: A, callId, frist: art, faelligAt: ZUKUNFT });
    }
    assert.deepEqual(await arten(callId), ["beginn", "elBein", "geld", "hoechstdauer", "klingel", "wiedergabe"]);
    await loeschen(callId);
    assert.deepEqual(await arten(callId), ["beginn", "geld", "hoechstdauer"]);
  });
}

test("Kriterium 6: wechselt der Besitz des Anrufs, tragen alle seine Fristen die Kennung der neuen Instanz", async () => {
  const callId = await abgehobenerAnruf();
  await speicher.setzeAbfrageFrist({ callId, tenantId: A, faelligAt: ZUKUNFT });
  await kontext(A);
  await db.query("UPDATE call SET instanz = 'instanz_af_alt' WHERE id = $1", [callId]);
  assert.deepEqual([...new Set((await fristen(callId)).map((zeile) => zeile.instanz))], ["instanz_af_alt"]);
  assert.equal(await speicher.uebernimmAnruf({ callId, tenantId: A, alt: "instanz_af_alt" }), true);
  const neu = (await anrufZeile(A, callId)).instanz;
  assert.notEqual(neu, "instanz_af_alt");
  assert.deepEqual([...new Set((await fristen(callId)).map((zeile) => zeile.instanz))], [neu]);
});

const ALTE_FASSUNG_SETZT = {
  hoechstdauer: "UPDATE call SET frist_hoechstdauer_at = $2 WHERE id = $1 AND status = 'active'",
  geld: "UPDATE call SET frist_geld_at = $2, frist_geld_versuche = 0, frist_geld_lease_bis = NULL WHERE id = $1 AND status = 'active'",
  abfrage: "UPDATE call SET frist_abfrage_at = $2, frist_abfrage_versuche = 0 WHERE id = $1 AND status = 'active'",
  uebergabe: `UPDATE call SET frist_uebergabe_versuche = 0,
    frist_uebergabe_at = CASE WHEN $2::timestamptz IS NULL THEN NULL ELSE LEAST(COALESCE(frist_uebergabe_at, $2::timestamptz), $2::timestamptz) END
    WHERE id = $1 AND status = 'active'`,
  klingel: "UPDATE vorspann_zustand SET frist_klingel_at = $2, frist_klingel_versuche = 0 WHERE call_id = $1",
};
const ALTE_FASSUNG_HOLT = {
  hoechstdauer: "UPDATE call SET frist_lease_bis = now() + $2 * interval '1 millisecond', frist_versuche = frist_versuche + 1 WHERE id = $1",
  geld: "UPDATE call SET frist_geld_lease_bis = now() + $2 * interval '1 millisecond', frist_geld_versuche = frist_geld_versuche + 1 WHERE id = $1",
  abfrage: "UPDATE call SET frist_abfrage_lease_bis = now() + $2 * interval '1 millisecond', frist_abfrage_versuche = frist_abfrage_versuche + 1 WHERE id = $1",
  uebergabe: "UPDATE call SET frist_uebergabe_lease_bis = now() + $2 * interval '1 millisecond', frist_uebergabe_versuche = frist_uebergabe_versuche + 1 WHERE id = $1",
  klingel: "UPDATE vorspann_zustand SET frist_klingel_lease_bis = now() + $2 * interval '1 millisecond', frist_klingel_versuche = frist_klingel_versuche + 1 WHERE call_id = $1",
};

async function alteFassung(sql, werte, tenantId = A) {
  await kontext(tenantId);
  await db.query(sql, werte);
}

test("Kriterium 7: setzt und holt die alte Fassung Hoechstdauer, Geld und Abfrage in call, stehen Zeitpunkt, Lease und Versuche gleich in anruf_frist", async () => {
  const callId = await abgehobenerAnruf(A, { maxDurationS: DAUER_S });
  for (const art of ["hoechstdauer", "geld", "abfrage"]) {
    const setze = ({ faelligAt }) => alteFassung(ALTE_FASSUNG_SETZT[art], [callId, faelligAt]);
    await setze({ faelligAt: VERGANGEN });
    await gleichDenAltenSpalten(callId, art);
    await alteFassung(ALTE_FASSUNG_HOLT[art], [callId, LEASE_MS]);
    const zeile = await frist(callId, art);
    assert.equal(zeile.versuche, 1);
    assert.ok(zeile.lease_bis);
    await gleichDenAltenSpalten(callId, art);
    await setze({ faelligAt: ZUKUNFT });
    assert.equal(ms((await frist(callId, art)).faellig_um), Date.parse(ZUKUNFT));
    await gleichDenAltenSpalten(callId, art);
  }
});

test("Kriterium 7: schreibt die alte Fassung nur Lease und Versuche der Standard-Hoechstdauer, bleibt ihr Zeitpunkt Abheben + Dauer", async () => {
  const callId = await abgehobenerAnruf(A, { maxDurationS: DAUER_S });
  const abgehoben = Date.parse((await anrufZeile(A, callId)).answered_at);
  await kontext(A);
  await db.query("UPDATE call SET frist_lease_bis = $2, frist_versuche = 3, frist_geld_lease_bis = $2, frist_geld_versuche = 2 WHERE id = $1", [callId, ZUKUNFT]);
  const hoechstdauer = await frist(callId, "hoechstdauer");
  assert.equal(ms(hoechstdauer.faellig_um), abgehoben + DAUER_S * MS_JE_S);
  await gleichDenAltenSpalten(callId, "hoechstdauer");
  const geld = await frist(callId, "geld");
  assert.equal(ms(geld.faellig_um), abgehoben);
  await gleichDenAltenSpalten(callId, "geld");
});

test("Kriterium 7: die Uebergabe der alten Fassung behaelt den frueheren Zeitpunkt, NULL entfernt sie aus anruf_frist", async () => {
  const callId = await abgehobenerAnruf();
  await alteFassung(ALTE_FASSUNG_SETZT.uebergabe, [callId, VERGANGEN]);
  await alteFassung(ALTE_FASSUNG_SETZT.uebergabe, [callId, ZUKUNFT]);
  assert.equal(ms((await frist(callId, "uebergabe")).faellig_um), Date.parse(VERGANGEN));
  await gleichDenAltenSpalten(callId, "uebergabe");
  await alteFassung(ALTE_FASSUNG_HOLT.uebergabe, [callId, LEASE_MS]);
  assert.equal((await frist(callId, "uebergabe")).versuche, 1);
  await gleichDenAltenSpalten(callId, "uebergabe");
  await alteFassung(ALTE_FASSUNG_SETZT.uebergabe, [callId, null]);
  assert.equal(await frist(callId, "uebergabe"), undefined);
});

test("Kriterium 7: setzt, holt und leert die alte Fassung eine Vorspann-Frist, folgt anruf_frist, auch ohne Anrufzeile", async () => {
  const callId = "c_af_vorspann_ohne_anruf";
  await vorspannAnlegen(A, callId);
  await alteFassung(ALTE_FASSUNG_SETZT.klingel, [callId, VERGANGEN]);
  const gesetzt = await frist(callId, "klingel");
  assert.equal(gesetzt.tenant_id, A);
  await gleichDenAltenSpalten(callId, "klingel");
  await alteFassung(ALTE_FASSUNG_HOLT.klingel, [callId, LEASE_MS]);
  assert.equal((await frist(callId, "klingel")).versuche, 1);
  await gleichDenAltenSpalten(callId, "klingel");
  await alteFassung(ALTE_FASSUNG_SETZT.klingel, [callId, null]);
  assert.deepEqual(await fristen(callId), []);
  await speicher.vorspannZustand.loesche({ tenantId: A, callId });
});

test("Kriterium 7: setzt die alte Fassung eine Vorspann-Frist fuer einen beendeten Anruf, entsteht keine Zeile", async () => {
  const callId = await abgehobenerAnruf();
  await vorspannAnlegen(A, callId);
  await speicher.endCallRecord(callId, "completed");
  await alteFassung(ALTE_FASSUNG_SETZT.klingel, [callId, VERGANGEN]);
  assert.deepEqual(await fristen(callId), []);
});

test("SG-40 Unter der App-Rolle ist ueber anruf_frist kein Anruf eines fremden Mandanten lesbar und die Tabelle hat nur Kennungen und Zeitpunkte", async () => {
  const callId = await abgehobenerAnruf(A);
  await kontext(B);
  const { rows } = await db.query("SELECT * FROM anruf_frist WHERE call_id = $1 ORDER BY art", [callId]);
  assert.deepEqual(rows.map((zeile) => zeile.art), ["beginn", "geld", "hoechstdauer"]);
  for (const zeile of rows) assert.deepEqual(Object.keys(zeile).sort(), SPALTEN);
  assert.deepEqual((await db.query("SELECT id FROM call WHERE id = ANY($1)", [rows.map((zeile) => zeile.call_id)])).rows, []);
  assert.deepEqual((await db.query("SELECT call_id FROM transcript_segment WHERE call_id = $1", [callId])).rows, []);
});
