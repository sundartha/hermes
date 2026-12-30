import assert from "node:assert/strict";
import { test } from "node:test";

import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";
import { mitVerbindung, POSTGRES_VARIABLE } from "./postgres-datenbank.js";
import { warteBis } from "../pg-helpers.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";
import { zweiProzesseAnAdresse } from "./zwei-prozesse-an-adresse.js";

const ZEITGRENZE_MS = 180_000;
const LAUF = "outage-hold-escalation";
const HOLD_PRAEFIX = "hold:platform_number_in_use:";

const holdMeldungen = (eingang) => eingang.meldungen.filter(({ id }) => id.startsWith(HOLD_PRAEFIX)).map(({ id, status }) => ({ id, status }));

function startnummerWartetAufFreigabe(adresse) {
  return mitVerbindung(adresse, async (verbindung) => {
    await verbindung.query("SELECT set_config('app.current_tenant', 'owner', false)");
    await verbindung.query("UPDATE tenant SET number_release_pending = true, suspended_at = '2026-01-01T00:00:00Z' WHERE id = 'owner'");
    const { rows } = await verbindung.query("SELECT id FROM number WHERE tenant_id = 'owner' AND status = 'active'");
    assert.equal(rows.length, 1, "genau die Startnummer wartet auf Freigabe");
    return rows[0].id;
  });
}

test("Überlappt derselbe geplante Lauf auf zwei Instanzen, endet der zweite, während Better Stack die Meldung des ersten festhält, und Better Stack bekommt genau eine", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (process.env.CI && !process.env[POSTGRES_VARIABLE]) assert.fail(`${POSTGRES_VARIABLE} fehlt in der CI, der Test darf nicht überspringen`);
  const datenbank = await echteDatenbankMitRolle(t);
  if (!datenbank) return;
  const eingang = await starteBetterStackAttrappe({ halteErste: HOLD_PRAEFIX });
  t.after(() => {
    eingang.freigeben();
    return eingang.close();
  });
  const { a, b } = await zweiProzesseAnAdresse(t, datenbank.adresse, {
    BETTERSTACK_ALERT_URL: eingang.url,
    PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: "60000",
  });
  for (const instanz of [a, b]) {
    await instanz.hintergrund.anhalten();
    await instanz.uhr.anhalten();
  }
  const nummer = await startnummerWartetAufFreigabe(datenbank.adresse);
  const genauEine = [{ id: `${HOLD_PRAEFIX}${nummer}`, status: "alert" }];

  const endeVonA = a.hintergrund.starte(LAUF);
  await Promise.race([warteBis(t, { quellen: [eingang.ereignisse] }, () => holdMeldungen(eingang).length === 1), endeVonA]);
  await b.hintergrund.starte(LAUF);
  assert.deepEqual(holdMeldungen(eingang), genauEine, "die zweite Instanz meldet nicht noch einmal");

  eingang.freigeben();
  await endeVonA;
  assert.deepEqual(holdMeldungen(eingang), genauEine);
});
