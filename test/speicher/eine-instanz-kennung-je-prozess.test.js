import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { config } from "../../src/config.ts";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { speicher, db } = await oeffneFassadeAufTestdatenbank();

const MANDANT = BOOTSTRAP_TENANT_ID;
const VERWAISTER_BESITZER = "alt-host:00000000-0000-4000-8000-000000000021";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const sonderzeichenMaskiert = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const KENNUNG_DIESES_PROZESSES = new RegExp(`^${sonderzeichenMaskiert(config.telemetry.telemetryInstanceId)}:${UUID}$`);

async function besitzerDesAnrufs(callId) {
  const { rows } = await db.query("SELECT instanz FROM call WHERE id = $1", [callId]);
  return rows[0]?.instanz;
}

async function verwaisterAnruf(callId) {
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, max_duration_s, instanz)
     VALUES ($1, $2, 'token', 'outbound', 'active', now()::text, 3600, $3)`,
    [callId, MANDANT, VERWAISTER_BESITZER],
  );
}

test("Instanz-Kennung: besitzLage().eigene hat die Form <telemetryInstanceId>:<UUID>", async () => {
  const { eigene } = await speicher.besitzLage();
  assert.match(eigene, KENNUNG_DIESES_PROZESSES, "erwartet: die eigene Kennung ist die Instanz-Kennung aus der Konfiguration mit einer UUID");
  assert.equal((await speicher.besitzLage()).eigene, eigene, "erwartet: dieselbe Kennung bei jedem Aufruf im Prozess");
});

test("Instanz-Kennung: ein neu angelegter Anruf trägt in der Spalte instanz die Kennung aus besitzLage", async () => {
  const anruf = speicher.createCall({ direction: "outbound", from: "+4930555008028", to: "+4915112348028", tenantId: MANDANT, provider: "telnyx" });
  await speicher.persistCall(anruf.id);
  const { eigene } = await speicher.besitzLage();
  assert.equal(await besitzerDesAnrufs(anruf.id), eigene, "erwartet: der neue Anruf gehört der eigenen Instanz");
});

test("Instanz-Kennung: das Lebenszeichen steht unter der Kennung aus besitzLage", async () => {
  const takt = await speicher.starteInstanzTakt();
  try {
    const { rows } = await db.query("SELECT kennung FROM instanz_lebenszeichen");
    const { eigene } = await speicher.besitzLage();
    assert.deepEqual(rows.map((zeile) => zeile.kennung), [eigene], "erwartet: genau ein Lebenszeichen unter der eigenen Kennung");
  } finally {
    await takt.stoppen();
    await takt.abmelden();
  }
});

test("Instanz-Kennung: die Übernahme eines verwaisten Anrufs trägt die Kennung aus besitzLage ein", async () => {
  const callId = "call_kennung_uebernahme";
  await verwaisterAnruf(callId);
  const gewonnen = await speicher.uebernimmAnruf({ callId, tenantId: MANDANT, alt: VERWAISTER_BESITZER });
  const { eigene } = await speicher.besitzLage();
  assert.equal(gewonnen, true, "erwartet: die Übernahme des verwaisten Anrufs gelingt");
  assert.equal(await besitzerDesAnrufs(callId), eigene, "erwartet: nach der Übernahme gehört der Anruf der eigenen Instanz");
});
