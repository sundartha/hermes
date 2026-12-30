import assert from "node:assert/strict";
import { test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { paketGutschreiben } from "../../src/billing/eingang.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { legeAnrufeAn, legeMandantAn, oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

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
const PAKET = Object.freeze({ auftrag: "7f3b0f52-6f0e-4a55-9d43-0a1f6b1d8c11", paket: "small", minuten: 10, preisCents: 599, sprache: "de", bestelltAt: new Date(JETZT) });

const FAELLE = [
  { kennung: "normal", ziel: "zu einem normalen Ziel", minutenfaktor: 1, verbraucht: 25, minutenLaenger: 10, endetInMinuten: 13 },
  { kennung: "teuer", ziel: "zu einem teuren Ziel, das doppelt zählt", minutenfaktor: 2, verbraucht: 20, minutenLaenger: 5, endetInMinuten: 8 },
];

const { speicher, db } = await oeffneFassadeAufTestdatenbank();
const abo = { stripePlanSlug: "starter", stripeCurrentPeriodStart: PERIODENBEGINN, stripeCurrentPeriodEnd: PERIODENENDE, stripeAboZustand: "aktiv" };

async function kaufeZehnMinuten(kunde, paket) {
  await speicher.minutenpaketAnlegen(kunde, { ...paket, zustimmungWortlaut: "Zustimmung" });
  await paketGutschreiben(
    { store: speicher, billing: {}, config: { billing: { minutenJeTarif: KONTINGENT_JE_TARIF } } },
    { tenant: kunde, currentPeriodEnd: PERIODENENDE },
    { ...paket, bezahltAt: null, storniertAt: null },
  );
}

for (const { kennung, ziel, minutenfaktor, verbraucht, minutenLaenger, endetInMinuten } of FAELLE) {
  test(`Kauft der Kunde während eines Gesprächs ${ziel} 10 Minuten, kann er ${minutenLaenger} Minuten länger sprechen`, async () => {
    const kunde = `t_paket_${kennung}`;
    const anruf = `call_paket_${kennung}`;
    const paket = { ...PAKET, rechnung: `in_${kennung}` };
    await legeMandantAn(db, kunde, abo);
    await legeAnrufeAn(db, [{ id: anruf, tenantId: kunde, direction: "outbound", status: "active", from: "+14155550123", to: "+493023125117", startedAt: ABGEHOBEN, answeredAt: ABGEHOBEN, endedAt: null, maxDurationS: 300, minutenfaktor }]);
    await speicher.recordUsageEventBestaetigt({ id: `ue_${kennung}`, tenantId: kunde, callId: null, kind: USAGE_EVENT_KIND.VOICE_MINUTE, quantity: verbraucht, costCents: 0, occurredAt: alsIso(JETZT - TAG_MS) });
    const minutenBisZumEnde = async () => {
      const { rows } = await db.query(FRIST_SQL, [anruf]);
      return (rows[0].faellig_um.getTime() - JETZT) / MINUTE_MS;
    };
    assert.equal(await minutenBisZumEnde(), 3, "Ausgangslage: Das Gespräch darf 5 Minuten dauern und läuft seit 2 Minuten");

    await kaufeZehnMinuten(kunde, paket);

    assert.equal(await minutenBisZumEnde(), endetInMinuten);
  });
}

test("Kauft der Kunde Minuten, während es beim Angerufenen noch klingelt, bekommt der Anruf kein Ende gesetzt", async () => {
  await legeMandantAn(db, "t_paket_klingelt", abo);
  await legeAnrufeAn(db, [{ id: "call_paket_klingelt", tenantId: "t_paket_klingelt", direction: "outbound", status: "active", from: "+14155550123", to: "+493023125117", startedAt: ABGEHOBEN, answeredAt: null, endedAt: null, maxDurationS: 300, minutenfaktor: 1 }]);

  await kaufeZehnMinuten("t_paket_klingelt", { ...PAKET, rechnung: "in_klingelt" });

  assert.deepEqual((await db.query(FRIST_SQL, ["call_paket_klingelt"])).rows, []);
});
