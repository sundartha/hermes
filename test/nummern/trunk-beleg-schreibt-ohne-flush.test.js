import assert from "node:assert/strict";
import { test } from "node:test";
import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import {
  SWEEP_FINGERABDRUCK,
  abweichendeLeitung,
  passendeLeitung,
  sweepeLeitungen,
} from "../gemeinsam/trunk-sweep-lauf.js";

const ANGELEGT_AM = "2026-12-02T10:00:00.000Z";
const GEPRUEFT_AM = "2026-12-03T11:00:00.000Z";
const SCHREIBFEHLER = "Testaufbau: gesperrt";

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
const { legeNummernAn } = await import("../pg-helpers.js");
const store = await import("../../src/store/eingang.js");

let zaehler = 0;

async function mandantMitNummer({ belegt = false } = {}) {
  zaehler += 1;
  const tenantId = `t_trunk_direkt_${zaehler}`;
  const e164 = `+1202556${String(zaehler).padStart(4, "0")}`;
  const registrierung = `phnum_trunk_${zaehler}`;
  const nummer = {
    id: `num_trunk_${zaehler}`,
    tenantId,
    e164,
    provider: "telnyx",
    status: "active",
    providerNumberId: `pnum_trunk_${zaehler}`,
    providerAgentPhoneNumberId: registrierung,
    country: "US",
    ...(belegt ? { elInboundTrunkBelegtAt: ANGELEGT_AM, elInboundTrunkZugangFp: SWEEP_FINGERABDRUCK } : {}),
  };
  await laufendesHermes().db.transaction((transaktion) => legeNummernAn(transaktion, { numbers: [nummer] }));
  return { tenantId, e164, registrierung };
}

const sweepe = (nummern, leitungFuer) =>
  sweepeLeitungen({
    nummern: store.speicherBereiche(store).nummern,
    leitungen: Object.fromEntries(nummern.map(({ registrierung, e164 }) => [registrierung, () => leitungFuer(e164)])),
    jetztIso: GEPRUEFT_AM,
  });

async function sweepeUndWarte(nummern, leitungFuer) {
  const ergebnis = await sweepe(nummern, leitungFuer);
  await store.schreibvorgaengeAbwarten();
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

test("K13: der gesetzte Trunk-Beleg steht in der Datenbank", async () => {
  const nummer = await mandantMitNummer();

  const { gescheitert } = await sweepeUndWarte([nummer], passendeLeitung);

  const zeile = await belegInDatenbank(nummer.tenantId);
  assert.equal(zeile.el_inbound_trunk_zugang_fp, SWEEP_FINGERABDRUCK);
  assert.equal(new Date(zeile.el_inbound_trunk_belegt_at).toISOString(), GEPRUEFT_AM);
  assert.equal(gescheitert, false);
});

test("K13: der geleerte Trunk-Beleg ist in der Datenbank geleert", async () => {
  const nummer = await mandantMitNummer({ belegt: true });
  assert.equal(new Date((await belegInDatenbank(nummer.tenantId)).el_inbound_trunk_belegt_at).toISOString(), ANGELEGT_AM);

  await sweepeUndWarte([nummer], abweichendeLeitung);

  assert.deepEqual(await belegInDatenbank(nummer.tenantId), { el_inbound_trunk_belegt_at: null, el_inbound_trunk_zugang_fp: null });
});

test("K13: scheitert das Schreiben eines Belegs, gilt der Lauf als gescheitert, der Fehlertext steht nicht im Protokoll, und die uebrigen Nummern bekommen ihren Beleg", async () => {
  const gesperrt = await mandantMitNummer();
  const andere = await mandantMitNummer();
  await laufendesHermes().db.exec(`
    CREATE FUNCTION test_trunk_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION '${SCHREIBFEHLER}'; END $$;
    CREATE TRIGGER test_trunk_gesperrt BEFORE UPDATE ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${gesperrt.tenantId}' AND NEW.el_inbound_trunk_belegt_at IS NOT NULL)
      EXECUTE FUNCTION test_trunk_gesperrt();`);

  const { zeilen, gescheitert } = await sweepe([gesperrt, andere], passendeLeitung);
  await Promise.allSettled([store.schreibvorgaengeAbwarten()]);
  await laufendesHermes().db.exec("DROP TRIGGER test_trunk_gesperrt ON number;");

  assert.equal((await belegInDatenbank(andere.tenantId)).el_inbound_trunk_zugang_fp, SWEEP_FINGERABDRUCK);
  assert.equal((await belegInDatenbank(gesperrt.tenantId)).el_inbound_trunk_belegt_at, null);
  assert.equal(gescheitert, true);
  assert.equal(zeilen.join("\n").includes(SCHREIBFEHLER), false);
});

test("K13: ein unveraenderter Beleg behaelt seinen ersten Zeitpunkt", async () => {
  const nummer = await mandantMitNummer({ belegt: true });

  const { gescheitert } = await sweepe([nummer], passendeLeitung);

  assert.equal(new Date((await belegInDatenbank(nummer.tenantId)).el_inbound_trunk_belegt_at).toISOString(), ANGELEGT_AM);
  assert.equal(gescheitert, false);
});
