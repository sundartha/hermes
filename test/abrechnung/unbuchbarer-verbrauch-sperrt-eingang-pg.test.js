import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { postTelnyxIncoming, seedWithTelnyxNumber } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const NEGATIV_UNTER_HALBEM_CENT = "-0.004";
const VERBRAUCH_SETZEN_SQL = `INSERT INTO usage (tenant_id, cost_eur) VALUES ($1, $2)
  ON CONFLICT (tenant_id) DO UPDATE SET cost_eur = EXCLUDED.cost_eur RETURNING tenant_id`;

for (const [nummer, roh] of [NEGATIV_UNTER_HALBEM_CENT, "-5", "NaN"].entries()) {
  test(`Eingehender Anruf an die Nummer eines Mandanten mit gespeichertem Verbrauch ${roh}: Kostendecken-Abweisung ab dem Laden des Werts`, async (t) => {
    const gesaet = await starteHermesAufPglite({ seed: seedWithTelnyxNumber() });
    const { rows } = await gesaet.sql(VERBRAUCH_SETZEN_SQL, [BOOTSTRAP_TENANT_ID, roh]);
    assert.equal(rows.length, 1, "der kaputte Verbrauch steht in der Datenbank");
    const srv = await gesaet.neustart();
    t.after(() => srv.stop());

    const antwort = await postTelnyxIncoming(srv, { callSid: `CA7322eingang${nummer}` });

    assert.equal(antwort.status, HTTP_OK);
    const texml = await antwort.text();
    assert.ok(
      texml.includes(LOCALES.en.budgetExhaustedHangup),
      `ein unbuchbarer gespeicherter Verbrauch (${roh}) muss den eingehenden Anruf wie bei erreichter Kostendecke mit der englischen Ansage beenden:\n${texml}`,
    );
    assert.match(texml, /<Hangup\/>/, texml);
  });
}
