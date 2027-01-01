import assert from "node:assert/strict";
import { test } from "node:test";

import { numbersDueForMonthMeter } from "../../src/billing/nummernmonat.ts";

const nummer = (id, status = "active", tenantId = "t_kunde") => ({ id, tenantId, e164: "+12025550123", status, provider: "telnyx", country: "US", providerNumberId: `pn_${id}` });

const TAUSCH = {
  id: "job_tausch",
  tenantId: "t_kunde",
  numberId: "num_neu",
  kind: "number_swap",
  status: "done",
  idempotencyKey: "tausch_num_alt",
  attempts: 1,
  lastError: null,
  createdAt: "2026-01-10T09:00:00.000Z",
};
const KAUF = { ...TAUSCH, id: "job_kauf", kind: "provision_number", idempotencyKey: "provision_num_neu" };

const LAGEN = [
  {
    fall: "Eine aktive Nummer ohne Beleg im Monat ist fällig",
    numbers: [nummer("num_a")],
    faellig: ["num_a"],
  },
  {
    fall: "Eine Nummer, die nicht aktiv ist, kostet den Kunden keine Monatsmiete",
    numbers: [nummer("num_kauf", "provisioning"), nummer("num_gescheitert", "failed"), nummer("num_frei", "released")],
    faellig: [],
  },
  {
    fall: "Eine Nummer mit Beleg im selben Monat wird nicht noch einmal gebucht",
    numbers: [nummer("num_a")],
    belege: [{ numberId: "num_a", occurredAt: "2026-01-02T09:00:00.000Z" }],
    faellig: [],
  },
  {
    fall: "Der Beleg einer Nummer deckt keine andere Nummer",
    numbers: [nummer("num_a"), nummer("num_b")],
    belege: [{ numberId: "num_a", occurredAt: "2026-01-02T09:00:00.000Z" }],
    faellig: ["num_b"],
  },
  {
    fall: "Mit dem Monatswechsel in UTC ist die Nummer wieder fällig",
    nowIso: "2026-02-01T00:00:00.000Z",
    numbers: [nummer("num_a")],
    belege: [{ numberId: "num_a", occurredAt: "2026-01-31T23:59:59.999Z" }],
    faellig: ["num_a"],
  },
  {
    fall: "Ein Beleg aus demselben Monat des Vorjahres zählt nicht",
    numbers: [nummer("num_a")],
    belege: [{ numberId: "num_a", occurredAt: "2025-01-15T09:00:00.000Z" }],
    faellig: ["num_a"],
  },
  {
    fall: "Ein Beleg ohne lesbares Datum zählt nicht",
    numbers: [nummer("num_a")],
    belege: [{ numberId: "num_a", occurredAt: "kein-datum" }],
    faellig: ["num_a"],
  },
  {
    fall: "Ist der Zeitpunkt des Laufs kein Datum, wird nichts gebucht",
    nowIso: "kein-datum",
    numbers: [nummer("num_a")],
    faellig: [],
  },
  {
    fall: "Die Nummer eines anderen Kunden zahlt dieser Kunde nicht",
    numbers: [nummer("num_a"), nummer("num_fremd", "active", "t_anderer")],
    faellig: ["num_a"],
  },
  {
    fall: "Ohne Angabe eines Kunden sind die Nummern aller Kunden fällig",
    tenantId: null,
    numbers: [nummer("num_a"), nummer("num_fremd", "active", "t_anderer")],
    faellig: ["num_a", "num_fremd"],
  },
  {
    fall: "Sind nach einem Tausch alte und neue Nummer aktiv, ist nur die neue fällig",
    numbers: [nummer("num_alt"), nummer("num_neu")],
    provisioningJobs: [TAUSCH],
    faellig: ["num_neu"],
  },
  {
    fall: "Ist der Monat für die alte Nummer gebucht, kostet die Ersatznummer in diesem Monat nichts",
    numbers: [nummer("num_alt", "released"), nummer("num_neu")],
    provisioningJobs: [TAUSCH],
    belege: [{ numberId: "num_alt", occurredAt: "2026-01-02T09:00:00.000Z" }],
    faellig: [],
  },
  {
    fall: "Ist der Monat für die Ersatznummer gebucht, kostet die noch aktive alte Nummer nichts",
    numbers: [nummer("num_alt"), nummer("num_neu")],
    provisioningJobs: [TAUSCH],
    belege: [{ numberId: "num_neu", occurredAt: "2026-01-12T09:00:00.000Z" }],
    faellig: [],
  },
  {
    fall: "Solange die Ersatznummer noch gekauft wird, bleibt die alte Nummer fällig",
    numbers: [nummer("num_alt"), nummer("num_neu", "provisioning")],
    provisioningJobs: [{ ...TAUSCH, status: "queued" }],
    faellig: ["num_alt"],
  },
  {
    fall: "Zwei Nummern ohne Tausch zählen als zwei Plätze",
    numbers: [nummer("num_alt"), nummer("num_neu")],
    provisioningJobs: [KAUF],
    faellig: ["num_alt", "num_neu"],
  },
];

for (const { fall, numbers, faellig, provisioningJobs = [], belege = [], nowIso = "2026-01-15T09:00:00.000Z", tenantId = "t_kunde" } of LAGEN) {
  test(`Monatsmiete: ${fall}`, () => {
    const ergebnis = numbersDueForMonthMeter({ numbers, provisioningJobs }, { nowIso, tenantId, belege });
    assert.deepEqual(ergebnis.map(({ id }) => id), faellig);
  });
}
