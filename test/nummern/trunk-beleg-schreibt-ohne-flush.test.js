import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";
import {
  SWEEP_FEHLER,
  SWEEP_FINGERABDRUCK,
  abweichendeLeitung,
  passendeLeitung,
  sweepeLeitungen,
} from "../gemeinsam/trunk-sweep-lauf.js";

const ANGELEGT_AM = "2026-12-02T10:00:00.000Z";
const GEPRUEFT_AM = "2026-12-03T11:00:00.000Z";
const SCHREIBFEHLER = "Testaufbau: gesperrt";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });
const store = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");

let zaehler = 0;

afterEach(() => {
  const zustand = store.load();
  zustand.numbers = zustand.numbers.filter(({ tenantId }) => !tenantId.startsWith("t_trunk_direkt_"));
  zustand.tenants = zustand.tenants.filter(({ id }) => !id.startsWith("t_trunk_direkt_"));
});

async function mandantMitNummer({ belegt = false } = {}) {
  zaehler += 1;
  const tenantId = `t_trunk_direkt_${zaehler}`;
  const e164 = `+1202556${String(zaehler).padStart(4, "0")}`;
  const registrierung = `phnum_trunk_${zaehler}`;
  const zustand = store.load();
  zustand.tenants.push({ id: tenantId, status: "active", kycLevel: "card", ownerName: "Trunk Tester" });
  zustand.numbers.push({
    id: `num_trunk_${zaehler}`,
    tenantId,
    e164,
    provider: "telnyx",
    status: "active",
    providerNumberId: `pnum_trunk_${zaehler}`,
    providerAgentPhoneNumberId: registrierung,
    country: "US",
    language: "en",
    paymentIntentId: null,
    ...(belegt ? { elInboundTrunkBelegtAt: ANGELEGT_AM, elInboundTrunkZugangFp: SWEEP_FINGERABDRUCK } : {}),
  });
  await store.nummernSichern(tenantId);
  return { tenantId, e164, registrierung };
}

const sweepe = (nummern, leitungFuer) =>
  sweepeLeitungen({
    nummern: store.speicherBereiche(store).nummern,
    leitungen: Object.fromEntries(nummern.map(({ registrierung, e164 }) => [registrierung, () => leitungFuer(e164)])),
    jetztIso: GEPRUEFT_AM,
  });

async function mitFlushHindernis(arbeit) {
  const fremd = {
    id: "job_fremd_trunk",
    tenantId: BOOTSTRAP_TENANT_ID,
    numberId: "num_gibt_es_nicht",
    kind: "provision_number",
    status: "queued",
    idempotencyKey: "job_fremd_trunk",
    createdAt: ANGELEGT_AM,
    attempts: 0,
  };
  store.load().provisioningJobs.push(fremd);
  const ergebnis = await arbeit();
  await store.drainFlushes().catch(() => {});
  store.load().provisioningJobs.splice(store.load().provisioningJobs.indexOf(fremd), 1);
  return ergebnis;
}

const belegInDatenbank = (tenantId) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const { rows } = await transaktion.query(
      "SELECT el_inbound_trunk_belegt_at, el_inbound_trunk_zugang_fp FROM number WHERE tenant_id = $1",
      [tenantId],
    );
    return rows[0];
  });

test("K13: scheitert der Gesamt-Flush an einer fremden Tabelle, steht der gesetzte Trunk-Beleg trotzdem in der Datenbank", async () => {
  const nummer = await mandantMitNummer();

  const zeilen = await mitFlushHindernis(() => sweepe([nummer], passendeLeitung));

  const zeile = await belegInDatenbank(nummer.tenantId);
  assert.equal(zeile.el_inbound_trunk_zugang_fp, SWEEP_FINGERABDRUCK);
  assert.equal(new Date(zeile.el_inbound_trunk_belegt_at).toISOString(), GEPRUEFT_AM);
  assert.equal(zeilen.includes(SWEEP_FEHLER), false);
});

test("K13: scheitert der Gesamt-Flush an einer fremden Tabelle, ist der geleerte Trunk-Beleg trotzdem in der Datenbank geleert", async () => {
  const nummer = await mandantMitNummer({ belegt: true });
  assert.equal(new Date((await belegInDatenbank(nummer.tenantId)).el_inbound_trunk_belegt_at).toISOString(), ANGELEGT_AM);

  await mitFlushHindernis(() => sweepe([nummer], abweichendeLeitung));

  assert.deepEqual(await belegInDatenbank(nummer.tenantId), { el_inbound_trunk_belegt_at: null, el_inbound_trunk_zugang_fp: null });
});

test("K13: scheitert das Schreiben eines Belegs, meldet der Sweep einen Fehler ohne dessen Text, und die uebrigen Nummern bekommen ihren Beleg", async () => {
  const gesperrt = await mandantMitNummer();
  const andere = await mandantMitNummer();
  await laufendesHermes().db.exec(`
    CREATE FUNCTION test_trunk_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION '${SCHREIBFEHLER}'; END $$;
    CREATE TRIGGER test_trunk_gesperrt BEFORE UPDATE ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${gesperrt.tenantId}' AND NEW.el_inbound_trunk_belegt_at IS NOT NULL)
      EXECUTE FUNCTION test_trunk_gesperrt();`);

  const zeilen = await sweepe([gesperrt, andere], passendeLeitung);
  await store.drainFlushes().catch(() => {});
  await laufendesHermes().db.exec("DROP TRIGGER test_trunk_gesperrt ON number;");

  assert.equal((await belegInDatenbank(andere.tenantId)).el_inbound_trunk_zugang_fp, SWEEP_FINGERABDRUCK);
  assert.equal((await belegInDatenbank(gesperrt.tenantId)).el_inbound_trunk_belegt_at, null);
  assert.equal(zeilen.at(-1), SWEEP_FEHLER);
  assert.equal(zeilen.join("\n").includes(SCHREIBFEHLER), false);
});

test("K13: ein unveraenderter Beleg behaelt seinen ersten Zeitpunkt", async () => {
  const nummer = await mandantMitNummer({ belegt: true });

  const zeilen = await sweepe([nummer], passendeLeitung);

  assert.equal(new Date((await belegInDatenbank(nummer.tenantId)).el_inbound_trunk_belegt_at).toISOString(), ANGELEGT_AM);
  assert.equal(zeilen.includes(SWEEP_FEHLER), false);
});
