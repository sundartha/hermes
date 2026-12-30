import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const A = "t_af_a";
const B = "t_af_b";
const ZIEL = "+4915112340001";
const ABSENDER = "+15005550006";
const LEASE_MS = 60_000;
const SPAETER = "2020-01-01T00:05:00.000Z";
const ZUKUNFT = "2099-01-01T00:00:00.000Z";
const DAUER_S = 300;
const MS_JE_S = 1000;

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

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

test("SG-40 Unter der App-Rolle ist ueber anruf_frist kein Anruf eines fremden Mandanten lesbar", async () => {
  const callId = await abgehobenerAnruf(A);
  await kontext(B);
  const { rows } = await db.query("SELECT * FROM anruf_frist WHERE call_id = $1 ORDER BY art", [callId]);
  assert.deepEqual(rows.map((zeile) => zeile.art), ["beginn", "geld", "hoechstdauer"]);
  assert.deepEqual((await db.query("SELECT id FROM call WHERE id = ANY($1)", [rows.map((zeile) => zeile.call_id)])).rows, []);
  assert.deepEqual((await db.query("SELECT call_id FROM transcript_segment WHERE call_id = $1", [callId])).rows, []);
});
