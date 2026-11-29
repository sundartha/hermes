import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { MAX_CALL_DURATION_CAP_S } from "../../src/begriffe/anrufe.ts";
import { RESERVE_LEAD_MINUTES, outboundReserveCents } from "../../src/begriffe/abrechnung.ts";
import { planCapReserveFindings, spendCapCoherence } from "../../src/boot-guard.ts";
import { CATALOG_SLUGS } from "../../src/plans.ts";
import { planCapCents } from "../../src/billing/plan-caps.ts";

test("outboundReserveCents ist eine reine Satz-Funktion - keine Dauer geht ein", () => {
  assert.equal(outboundReserveCents(30), 30 * RESERVE_LEAD_MINUTES);
  assert.equal(outboundReserveCents(20), 20 * RESERVE_LEAD_MINUTES);
  assert.equal(outboundReserveCents.length, 1, "genau EIN Argument - die Dauer ist raus");
});

test("KS-P3: spendCapCoherence nimmt keine Gespraechsdauer mehr entgegen", () => {
  const eingabe = { tenantDefaultCents: 1500, platformCapCents: 3000, maxTariffCents: 30 };
  assert.deepEqual(spendCapCoherence(eingabe), [], "ausgelieferte Konfiguration ist kohaerent");
  assert.deepEqual(
    spendCapCoherence({ ...eingabe, maxCallDurationS: MAX_CALL_DURATION_CAP_S }),
    [],
    "ein zusaetzliches Dauer-Feld aendert nichts (es wird nicht gelesen)",
  );
});

test("KS-P3: die angehobene Obergrenze erzeugt bei der ausgelieferten Konfiguration keinen fatalen Plan-Decken-Befund", () => {
  const findings = planCapReserveFindings({
    slugs: CATALOG_SLUGS,
    capForSlug: (slug) => planCapCents(slug, config.billing),
    maxTariffCents: config.billing.voiceTariffDefaultCents,
  });
  assert.deepEqual(findings, [], "Reserve (Satz * Vorlauffenster) traegt die kleinste Plan-Decke");
});

test("KS-P3: die Plan-Decken-Pruefung bleibt SCHARF - eine zu kleine Decke feuert weiterhin fatal", () => {
  const findings = planCapReserveFindings({
    slugs: ["winzig"],
    capForSlug: () => 600,
    maxTariffCents: 400,
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].fatal, true);
  assert.match(findings[0].message, /800 Cent/, "die Meldung nennt die tatsaechliche Reserve");
});
