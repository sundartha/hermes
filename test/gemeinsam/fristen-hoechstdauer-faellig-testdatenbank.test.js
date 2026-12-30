import { test } from "node:test";
import assert from "node:assert/strict";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { setzeFrist } from "./frist-setzen.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const MANDANT = "t_fhd_a";
const LEASE_MS = 60_000;
const ELEVENLABS_HOECHSTDAUER_S = 7200;
const GESPEICHERTE_HOECHSTDAUER_S = 120;
const GROSSE_HOECHSTDAUER_S = 100_000;
const ANFRAGE = { art: "hoechstdauer", limitJeMandant: 50, leaseMs: LEASE_MS };

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

const kontext = (tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);

await kontext(MANDANT);
await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [MANDANT]);
await kontext("");

async function anruf(id, { abgehobenVorS, maxDurationS = null, fristVorS = null }) {
  await kontext(MANDANT);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
     VALUES ($1, $2, $3, 'outbound', 'active', now()::text,
       (now() - $4::int * interval '1 second')::text, $5::int)`,
    [id, MANDANT, `tok_${id}`, abgehobenVorS, maxDurationS],
  );
  if (fristVorS !== null)
    await setzeFrist((text, werte) => db.query(text, werte), { callId: id, art: "hoechstdauer", inZeit: `-${fristVorS} seconds` });
  await kontext("");
}

async function zeitpunkte(id, dauerS) {
  await kontext(MANDANT);
  const { rows } = await db.query(
    `SELECT answered_at::timestamptz + $2::int * interval '1 second' AS abgehoben_plus_dauer,
       (SELECT faellig_um FROM anruf_frist WHERE call_id = call.id AND art = 'hoechstdauer') AS frist
     FROM call WHERE id = $1`,
    [id, dauerS],
  );
  await kontext("");
  return rows[0];
}

const findeTreffer = (treffer, id) => treffer.find((eintrag) => eintrag.callId === id);

test("Hoechstdauer-Frist: ohne gespeicherte Hoechstdauer faellig ab Abheben plus 7200 s", async () => {
  await anruf("hd_null_faellig", { abgehobenVorS: 7300 });
  const eintrag = findeTreffer(await speicher.faelligeFristen(ANFRAGE), "hd_null_faellig");
  assert.ok(eintrag, "abgehoben vor 7300 s ohne max_duration_s muss faellig sein");
  const { abgehoben_plus_dauer: erwartet } = await zeitpunkte("hd_null_faellig", ELEVENLABS_HOECHSTDAUER_S);
  assert.equal(Date.parse(eintrag.faelligAt), erwartet.getTime(), "faelligAt muss Abheben plus 7200 s sein");
});

test("Hoechstdauer-Frist: ohne gespeicherte Hoechstdauer vor 7200 s nach dem Abheben nicht faellig", async () => {
  await anruf("hd_null_frueh", { abgehobenVorS: 7100 });
  const treffer = await speicher.faelligeFristen(ANFRAGE);
  assert.equal(findeTreffer(treffer, "hd_null_frueh"), undefined, "abgehoben vor 7100 s darf noch nicht faellig sein");
});

test("Hoechstdauer-Frist: gespeicherte Hoechstdauer von 120 s ist nach 130 s faellig ab Abheben plus 120 s", async () => {
  await anruf("hd_120", { abgehobenVorS: 130, maxDurationS: GESPEICHERTE_HOECHSTDAUER_S });
  const eintrag = findeTreffer(await speicher.faelligeFristen(ANFRAGE), "hd_120");
  assert.ok(eintrag, "abgehoben vor 130 s mit max_duration_s 120 muss faellig sein");
  const { abgehoben_plus_dauer: erwartet } = await zeitpunkte("hd_120", GESPEICHERTE_HOECHSTDAUER_S);
  assert.equal(Date.parse(eintrag.faelligAt), erwartet.getTime(), "faelligAt muss Abheben plus 120 s sein");
});

test("Hoechstdauer-Frist: gespeicherte Hoechstdauer 0 gilt wie keine, nach 130 s nicht faellig", async () => {
  await anruf("hd_null_sekunden", { abgehobenVorS: 130, maxDurationS: 0 });
  const treffer = await speicher.faelligeFristen(ANFRAGE);
  assert.equal(findeTreffer(treffer, "hd_null_sekunden"), undefined, "max_duration_s 0 muss wie 7200 s gelten");
});

test("Hoechstdauer-Frist: eine gesetzte Frist in der Vergangenheit gilt trotz grosser gespeicherter Hoechstdauer", async () => {
  await anruf("hd_frist_gesetzt", { abgehobenVorS: 60, maxDurationS: GROSSE_HOECHSTDAUER_S, fristVorS: 30 });
  const eintrag = findeTreffer(await speicher.faelligeFristen(ANFRAGE), "hd_frist_gesetzt");
  assert.ok(eintrag, "eine gesetzte, vergangene Hoechstdauer-Frist muss faellig sein");
  const { frist } = await zeitpunkte("hd_frist_gesetzt", 0);
  assert.equal(Date.parse(eintrag.faelligAt), frist.getTime(), "faelligAt muss die gesetzte Hoechstdauer-Frist sein");
});
