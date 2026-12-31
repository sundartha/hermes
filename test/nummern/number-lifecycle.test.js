import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  requestNumber,
  canTransitionNumber,
  findNumber,
} from "../../src/store/state-ops.js";
import { mandantenMitHaengenderNummer } from "../../src/store/zustand/nummern.ts";
import { NUMBER_STATUS, NUMBER_TRANSITIONS } from "../../src/begriffe/nummern.ts";
import { TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import { resolveProvisionRetry } from "../../src/nummern/eingang.ts";

const bildOhneBindungen = () => ({ ...makeDefaultState(), numbers: [], provisioningJobs: [], platformNumberUse: [] });
const fremdeBindung = (e164, purpose) => ({
  id: `pnu_${purpose}_${e164}`, e164, purpose, provider: "telnyx", tenantId: null,
  providerNumberId: null, boundAt: "2026-01-01T00:00:00.000Z", releasedAt: null, note: null,
});
const CAPS = { maxNumbersPerTenant: 1 };
const IN_EINRICHTUNG = "die angeforderte Nummer ist sofort im Zustand provisioning";
const seedTenant = (s, id = "t_user1", status = TENANT_STATUS.ACTIVE) => s.tenants.push({ id, status });
const setzeStatus = (s, numberId, felder) => Object.assign(findNumber(s, numberId), felder);
const aktivieren = (s, numberId, { e164, providerNumberId }) =>
  setzeStatus(s, numberId, { status: NUMBER_STATUS.ACTIVE, e164, providerNumberId });

test("canTransitionNumber: legale Kette erlaubt, Spruenge verboten", () => {
  assert.equal(canTransitionNumber(NUMBER_STATUS.PROVISIONING, NUMBER_STATUS.ACTIVE), true);
  assert.equal(canTransitionNumber(NUMBER_STATUS.PROVISIONING, NUMBER_STATUS.FAILED), true);
  assert.equal(canTransitionNumber(NUMBER_STATUS.PROVISIONING, NUMBER_STATUS.RELEASED), false);
  assert.equal(canTransitionNumber(NUMBER_STATUS.RELEASED, NUMBER_STATUS.ACTIVE), false);
  assert.equal(canTransitionNumber("garbage", NUMBER_STATUS.ACTIVE), false);
  for (const entfallen of ["requested", "capturing", "suspended"]) {
    for (const ziel of Object.values(NUMBER_STATUS))
      assert.equal(canTransitionNumber(entfallen, ziel), false, `aus dem entfallenen Zustand ${entfallen} fuehrt kein Weg nach ${ziel}`);
  }
});

test("requestNumber: happy path -> status provisioning, KEINE e164/Kauf", () => {
  const s = bildOhneBindungen();
  seedTenant(s);
  const res = requestNumber(s, { tenantId: "t_user1", ...CAPS });
  assert.equal(res.ok, true);
  assert.equal(res.wert.number.status, "provisioning", IN_EINRICHTUNG);
  assert.equal(res.wert.number.e164, null, "Nummer in Einrichtung hat noch keine e164");
});

test("requestNumber: per-Tenant-Cap blockt", () => {
  const s = bildOhneBindungen();
  seedTenant(s);
  assert.equal(requestNumber(s, { tenantId: "t_user1", ...CAPS }).ok, true);
  const second = requestNumber(s, { tenantId: "t_user1", ...CAPS });
  assert.equal(second.ok, false);
  assert.equal(second.fehler, "tenant_cap");
});

test("requestNumber: unbekannter/inaktiver Tenant blockt (fail-closed)", () => {
  const s = bildOhneBindungen();
  assert.equal(requestNumber(s, { tenantId: "nope", ...CAPS }).fehler, "tenant_inactive");
  seedTenant(s, "susp", TENANT_STATUS.SUSPENDED);
  assert.equal(requestNumber(s, { tenantId: "susp", ...CAPS }).fehler, "tenant_inactive");
});

test("requestNumber: eine gescheiterte oder freigegebene Nummer belegt keinen Platz, erst eine lebende sperrt die naechste", () => {
  const s = bildOhneBindungen();
  seedTenant(s);
  const anfragen = () => requestNumber(s, { tenantId: "t_user1", ...CAPS });
  setzeStatus(s, anfragen().wert.number.id, { status: NUMBER_STATUS.FAILED });
  const nachScheitern = anfragen();
  assert.equal(nachScheitern.ok, true, "eine gescheiterte Nummer sperrt nicht");
  setzeStatus(s, nachScheitern.wert.number.id, { status: NUMBER_STATUS.RELEASED, e164: null });
  assert.equal(anfragen().ok, true, "eine freigegebene Nummer sperrt nicht");
  assert.equal(anfragen().fehler, "tenant_cap");
});

const ERLAUBTE_UEBERGAENGE = {
  provisioning: ["active", "failed"],
  active: ["released"],
  failed: ["released"],
  released: [],
};
const ALLE_STATUS = Object.keys(ERLAUBTE_UEBERGAENGE);

test("[NIE1] Uebergangstabelle erlaubt genau die vorgesehenen Zielstatus, aus released keinen", async () => {
  const { NUMBER_TRANSITIONS } = await import("../../src/begriffe/nummern.ts");
  assert.deepEqual(
    Object.fromEntries(Object.entries(NUMBER_TRANSITIONS).map(([von, nach]) => [von, [...nach]])),
    ERLAUBTE_UEBERGAENGE,
  );
  for (const von of ALLE_STATUS) {
    for (const nach of ALLE_STATUS) {
      assert.equal(
        canTransitionNumber(von, nach),
        ERLAUBTE_UEBERGAENGE[von].includes(nach),
        `${von} -> ${nach}`,
      );
    }
  }
});

test("[NIE2] Nummernstatus: eine angeforderte Nummer ist provisioning, die Status heissen provisioning, active, failed und released", () => {
  const s = bildOhneBindungen();
  seedTenant(s);
  const { number } = requestNumber(s, { tenantId: "t_user1", ...CAPS }).wert;
  assert.equal(findNumber(s, number.id).status, "provisioning", IN_EINRICHTUNG);
  assert.deepEqual(
    { ...NUMBER_STATUS },
    {
      PROVISIONING: "provisioning",
      ACTIVE: "active",
      FAILED: "failed",
      RELEASED: "released",
    },
  );
});

test("[NIE3] Status eines Bereitstellungsjobs sind queued, done und failed", async () => {
  const { PROVISIONING_JOB_STATUS } = await import("../../src/begriffe/nummern.ts");
  assert.deepEqual(
    { ...PROVISIONING_JOB_STATUS },
    { QUEUED: "queued", DONE: "done", FAILED: "failed" },
  );
  assert.ok(Object.isFrozen(PROVISIONING_JOB_STATUS));
});

test("[NIE4] Uebergang in unbekannten Status wird aus keinem Status angenommen", () => {
  const unbekannterStatus = "unbekannt";
  for (const von of [...ALLE_STATUS, "garbage"]) {
    assert.equal(canTransitionNumber(von, unbekannterStatus), false, `${von} -> unbekannt`);
  }
});

import {
  redriveAgeHoldReason,
  setContractEndCleanupPending,
  contractEndCleanupPending,
  tenantsPendingContractEndCleanup,
  platformHoldEscalationCandidates,
  setSuspendedAtIfAbsent,
} from "../../src/store/state-ops.js";

const MAX_AGE_MS = 120_000;
const BEZUGSZEIT_ISO = "2026-01-01T00:00:00.000Z";
const BEZUGSZEIT_MS = Date.parse(BEZUGSZEIT_ISO);

const aktiveNummer = (zustand, tenantId, e164) => {
  seedTenant(zustand, tenantId);
  const { number } = requestNumber(zustand, { tenantId, ...CAPS }).wert;
  assert.equal(number.status, "provisioning", IN_EINRICHTUNG);
  aktivieren(zustand, number.id, { e164, providerNumberId: `tnx_${tenantId}` });
  return findNumber(zustand, number.id);
};

test("redriveAgeHoldReason: fehlender oder unlesbarer Zeitstempel, zu alt, Grenze", () => {
  const nowMs = BEZUGSZEIT_MS;
  const vor = (alterMs) => ({ createdAt: new Date(nowMs - alterMs).toISOString() });
  assert.equal(redriveAgeHoldReason({}, nowMs, MAX_AGE_MS), "unknown_age");
  assert.equal(redriveAgeHoldReason({ createdAt: "kein-datum" }, nowMs, MAX_AGE_MS), "unknown_age");
  assert.equal(redriveAgeHoldReason(vor(MAX_AGE_MS + 1), nowMs, MAX_AGE_MS), "too_old");
  assert.equal(redriveAgeHoldReason(vor(MAX_AGE_MS), nowMs, MAX_AGE_MS), null);
});

test("Vertragsende-Aufraeumen: setzen, nur genannte Felder aendern, Standard false", () => {
  const zustand = bildOhneBindungen();
  assert.equal(
    setContractEndCleanupPending(zustand, "t_unbekannt", { numberReleasePending: true }),
    null,
  );
  const keineFlags = { numberReleasePending: false };
  assert.deepEqual(contractEndCleanupPending(zustand, "t_unbekannt"), keineFlags, "es gibt nur noch den Vermerk zur Nummern-Freigabe");
  seedTenant(zustand, "t_cleanup");
  assert.deepEqual(contractEndCleanupPending(zustand, "t_cleanup"), keineFlags);
  assert.equal(setContractEndCleanupPending(zustand, "t_cleanup").id, "t_cleanup");
  setContractEndCleanupPending(zustand, "t_cleanup", { numberReleasePending: true });
  assert.deepEqual(contractEndCleanupPending(zustand, "t_cleanup"), { numberReleasePending: true });
  setContractEndCleanupPending(zustand, "t_cleanup", { numberReleasePending: false });
  assert.deepEqual(contractEndCleanupPending(zustand, "t_cleanup"), { numberReleasePending: false });
});

test("tenantsPendingContractEndCleanup: genau die Mandanten mit offener Nummern-Freigabe, ein alter Vermerk zur Login-Löschung zählt nicht", () => {
  const zustand = bildOhneBindungen();
  seedTenant(zustand, "t_nummer");
  seedTenant(zustand, "t_workos");
  seedTenant(zustand, "t_nichts");
  setContractEndCleanupPending(zustand, "t_nummer", { numberReleasePending: true });
  setContractEndCleanupPending(zustand, "t_workos", { workosDeletePending: true });
  assert.deepEqual(
    tenantsPendingContractEndCleanup(zustand).map((tenant) => tenant.id),
    ["t_nummer"],
    "nur der offene Vermerk zur Nummern-Freigabe zählt",
  );
});

test("platformHoldEscalationCandidates: nur Nummer-Freigabe, alt genug, Halt durch Plattform-Nutzung", () => {
  const zustand = bildOhneBindungen();
  const nowMs = BEZUGSZEIT_MS + MAX_AGE_MS;
  const festgehalten = aktiveNummer(zustand, "t_halt", "+4915755500108");
  setSuspendedAtIfAbsent(zustand, "t_halt", BEZUGSZEIT_ISO);
  setContractEndCleanupPending(zustand, "t_halt", { numberReleasePending: true });
  zustand.platformNumberUse.push(fremdeBindung(festgehalten.e164, "p"));

  const nurWorkos = aktiveNummer(zustand, "t_workos", "+4915755500109");
  setSuspendedAtIfAbsent(zustand, "t_workos", BEZUGSZEIT_ISO);
  setContractEndCleanupPending(zustand, "t_workos", { workosDeletePending: true });
  zustand.platformNumberUse.push(fremdeBindung(nurWorkos.e164, "p"));

  const imGespraech = aktiveNummer(zustand, "t_call", "+4915755500110");
  setSuspendedAtIfAbsent(zustand, "t_call", BEZUGSZEIT_ISO);
  setContractEndCleanupPending(zustand, "t_call", { numberReleasePending: true });
  zustand.calls.push({ id: "call_x", status: "active", from: imGespraech.e164, to: "+4915700000000" });

  const ids = (grenze) =>
    platformHoldEscalationCandidates(zustand, { nowMs: grenze, maxAgeMs: MAX_AGE_MS }).map((n) => n.id);
  assert.deepEqual(ids(nowMs + 1), [festgehalten.id]);
  assert.deepEqual(ids(nowMs), []);
});

test("requestNumber vergibt eine Kennung mit Praefix num_", () => {
  const state = bildOhneBindungen();
  seedTenant(state);
  const result = requestNumber(state, { tenantId: "t_user1", ...CAPS });
  assert.equal(result.ok, true);
  const { number } = result.wert;
  assert.ok(number.id.startsWith("num_"));
});

const UNBEKANNTER_AUSGANGSSTATUS = "stufe_unbekannt";

test("C(b) canTransitionNumber: erlaubter Uebergang ja, unbekannter Ausgangsstatus nie", () => {
  assert.equal(canTransitionNumber(NUMBER_STATUS.ACTIVE, NUMBER_STATUS.RELEASED), true);
  assert.equal(canTransitionNumber(NUMBER_STATUS.RELEASED, NUMBER_STATUS.ACTIVE), false);
  assert.equal(Object.keys(NUMBER_TRANSITIONS).includes(UNBEKANNTER_AUSGANGSSTATUS), false);
  assert.equal(canTransitionNumber(UNBEKANNTER_AUSGANGSSTATUS, NUMBER_STATUS.ACTIVE), false);
  assert.equal(canTransitionNumber(UNBEKANNTER_AUSGANGSSTATUS, NUMBER_STATUS.RELEASED), false);
});

const HAENGENDE_NUMMERN = [
  ["ein zahlender Kunde mit einer haengenden Nummer", "aktiv", ["provisioning"], ["t1"]],
  ["ein zahlender Kunde mit zwei haengenden Nummern, nur einmal", "aktiv", ["provisioning", "provisioning"], ["t1"]],
  ["ein zahlender Kunde mit aktiver Nummer nicht", "aktiv", ["active"], []],
  ["ein Kunde mit beendetem Abo nicht", "beendet", ["provisioning"], []],
  ["ein Kunde ohne Abo nicht", "ohne_abo", ["provisioning"], []],
  ["ein Kunde mit offener Zahlung nicht", "zahlung_offen", ["provisioning"], []],
  ["ein Kunde ohne gespeicherten Abo-Zustand nicht", null, ["provisioning"], []],
];

for (const [fall, stripeAboZustand, status, erwartet] of HAENGENDE_NUMMERN) {
  test(`Der Stundenabgleich nimmt haengende Nummern nur fuer zahlende Kunden wieder auf: ${fall}`, () => {
    const bild = {
      ...bildOhneBindungen(),
      tenants: [{ id: "t1", status: "active", stripeAboZustand }],
      numbers: status.map((stand, i) => ({ id: `num_${i}`, tenantId: "t1", status: stand })),
    };

    assert.deepEqual(mandantenMitHaengenderNummer(bild), erwartet);
  });
}

for (const status of ["queued", "done", "failed"]) {
  test(`Ein Anstoss setzt eine haengende Nummer mit ihrem Auftrag fort, auch wenn der Auftrag auf ${status} steht`, () => {
    const auftrag = { id: "job_1", tenantId: "t1", numberId: "num_1", kind: "provision_number", status };
    const bild = {
      ...bildOhneBindungen(),
      tenants: [{ id: "t1", status: "active" }],
      numbers: [{ id: "num_1", tenantId: "t1", status: "provisioning" }],
      provisioningJobs: [auftrag],
    };

    assert.deepEqual(resolveProvisionRetry(bild, { tenantId: "t1", tenantCountry: "US", ...CAPS }), {
      ok: true,
      wert: { reason: "redrive", numberId: "num_1", jobId: "job_1", job: auftrag },
    });
  });
}
