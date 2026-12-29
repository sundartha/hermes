import assert from "node:assert/strict";
import { test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { paketGutschreiben } from "../../src/billing/minutenpaket-gutschrift.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { legeAnrufeAn, legeMandantAn, oeffneFassadeAufPglite } from "../pg-helpers.js";

const KUNDE = "t_paket_im_gespraech";
const ANRUF = "call_paket_im_gespraech";
const MINUTE_MS = 60_000;
const TAG_MS = 86_400_000;
steuereTestUhr({ art: "anhalten" });
const JETZT = jetztMs();
const alsIso = (ms) => new Date(ms).toISOString();
const inSekunden = (ms) => Math.floor(ms / 1000);
const ABGEHOBEN = alsIso(JETZT - 2 * MINUTE_MS);
const PERIODENBEGINN = inSekunden(JETZT - 5 * TAG_MS);
const PERIODENENDE = inSekunden(JETZT + 25 * TAG_MS);
const FRIST_SQL = "SELECT faellig_um FROM anruf_frist WHERE call_id = $1 AND art = 'hoechstdauer'";
const PAKET = Object.freeze({ rechnung: "in_im_gespraech", auftrag: "7f3b0f52-6f0e-4a55-9d43-0a1f6b1d8c11", paket: "small", minuten: 10, preisCents: 599, bestelltAt: new Date(JETZT) });

test("Kauft der Kunde während eines Gesprächs 10 Minuten, endet es 10 Minuten später als vorher", async () => {
  const { speicher, db } = await oeffneFassadeAufPglite();
  await legeMandantAn(db, KUNDE, { stripePlanSlug: "starter", stripeCurrentPeriodStart: PERIODENBEGINN, stripeCurrentPeriodEnd: PERIODENENDE, stripeAboZustand: "aktiv" });
  await legeAnrufeAn(db, [{ id: ANRUF, tenantId: KUNDE, direction: "outbound", status: "active", from: "+14155550123", to: "+493023125117", startedAt: ABGEHOBEN, answeredAt: ABGEHOBEN, endedAt: null, maxDurationS: 300 }]);
  await speicher.recordUsageEventBestaetigt({ id: "ue_vorher", tenantId: KUNDE, callId: null, kind: USAGE_EVENT_KIND.VOICE_MINUTE, quantity: 25, costCents: 0, occurredAt: alsIso(JETZT - TAG_MS) });
  const minutenBisZumEnde = async () => {
    const { rows } = await db.query(FRIST_SQL, [ANRUF]);
    return (rows[0].faellig_um.getTime() - JETZT) / MINUTE_MS;
  };
  assert.equal(await minutenBisZumEnde(), 3, "Ausgangslage: 25 von 30 Minuten verbraucht, das Gespräch läuft seit 2 Minuten");

  await speicher.minutenpaketAnlegen(KUNDE, { ...PAKET, zustimmungWortlaut: "Zustimmung" });
  await paketGutschreiben(
    { store: speicher, billing: {}, config: { billing: { minutenJeTarif: KONTINGENT_JE_TARIF } } },
    { tenant: KUNDE, sprache: "de", currentPeriodEnd: PERIODENENDE },
    { ...PAKET, bezahltAt: null, storniertAt: null },
  );

  assert.equal(await minutenBisZumEnde(), 13);
});
