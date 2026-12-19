import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { seedState, postTelnyxIncoming } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { isoVor } from "../_iel-inbound-harness.js";

const HTTP_OK = 200;
const GLEICHZEITIGE_SERVER = 2;
const SEKUNDEN_JE_TAG = 86_400;
const MS_JE_SEKUNDE = 1000;
const PERIODE_SEIT_TAGEN = 5;

const KUNDE = "tenant-decke-eingang";
const KUNDEN_NUMMER = "+4915110000081";
const BETREIBER_NUMMER = "+4915110000082";
const ANRUFER = "+4915199999981";

const ABSAGE = LOCALES.en.budgetExhaustedHangup;

const DECKE_SETZEN_SQL = `INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, 0, 0)
  ON CONFLICT (tenant_id) DO UPDATE SET budget_cents = 0, hard_cap_cents = 0 RETURNING tenant_id`;
const KOPIE_AKTIV_SQL = "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1";

const periodenbeginn = () => Math.floor(Date.parse(isoVor(PERIODE_SEIT_TAGEN * SEKUNDEN_JE_TAG)) / MS_JE_SEKUNDE);

function saat() {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Antonio" },
      {
        id: KUNDE,
        status: "active",
        idpSubject: "sub-decke-eingang",
        ownerName: "Kunde",
        kycLevel: "card",
        stripePlanSlug: "starter",
        stripeCurrentPeriodStart: periodenbeginn(),
      },
    ],
    numbers: [
      vorspannSeedNummer({ tenantId: KUNDE, nummer: KUNDEN_NUMMER }),
      vorspannSeedNummer({ tenantId: BOOTSTRAP_TENANT_ID, nummer: BETREIBER_NUMMER }),
    ],
  });
}

async function eingehendBeiErreichterDecke(nummer, mandant) {
  const gesaet = await starteHermesAufPglite({ env: { MULTI_TENANT: "true", MAX_BUDGET_EUR: "0" }, seed: saat() });
  let srv = gesaet;
  try {
    const { rows } = await gesaet.sql(DECKE_SETZEN_SQL, [mandant]);
    assert.equal(rows.length, 1, "die Kostendecke 0 steht in der Datenbank");
    await gesaet.sql(KOPIE_AKTIV_SQL, [KUNDE]);
    srv = await gesaet.neustart();
    const res = await postTelnyxIncoming(srv, { callSid: `CA-decke-${nummer.slice(-4)}`, from: ANRUFER, to: nummer });
    assert.equal(res.status, HTTP_OK);
    return await res.text();
  } finally {
    await srv.stop();
  }
}

function durchgestellt(texml, warum) {
  assert.ok(!texml.includes(ABSAGE), `${warum}: keine Absage wegen der Kostendecke, bekommen:\n${texml}`);
  assert.match(texml, /<Dial\b/, `${warum}: erwartet die Uebergabe per <Dial>, bekommen:\n${texml}`);
}

describe("Eingehende Anrufe bei erreichter Kostendecke", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("Aktiver Kunde mit Restminuten und Kostendecke 0: eingehender Anruf wird durchgestellt", async () => {
    const texml = await eingehendBeiErreichterDecke(KUNDEN_NUMMER, KUNDE);
    durchgestellt(texml, "aktiv, 30 Restminuten, Decke 0");
  });

  test("Betreiber-Mandant mit Kostendecke 0: eingehender Anruf wird durchgestellt", async () => {
    const texml = await eingehendBeiErreichterDecke(BETREIBER_NUMMER, BOOTSTRAP_TENANT_ID);
    durchgestellt(texml, "Betreiber, Decke 0");
  });
});
