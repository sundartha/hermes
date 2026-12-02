import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";

const ANGELEGT_AM = "2026-12-02T10:00:00.000Z";
const SIP_USER = "trunk-direkt-sip-benutzer";
const AGENT = "agent_trunk_direkt";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });
const store = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");
const { makeTrunkSweep } = await import("../../src/elevenlabs/inbound-trunk-beleg.ts");
const { zugangsFingerabdruck } = await import("../../src/elevenlabs/inbound-path-decision.ts");

let zaehler = 0;

afterEach(() => {
  const zustand = store.load();
  zustand.numbers = zustand.numbers.filter(({ tenantId }) => !tenantId.startsWith("t_trunk_direkt_"));
  zustand.tenants = zustand.tenants.filter(({ id }) => !id.startsWith("t_trunk_direkt_"));
});

async function mandantMitNummer({ belegt = false } = {}) {
  zaehler += 1;
  const tenantId = `t_trunk_direkt_${zaehler}`;
  const zustand = store.load();
  zustand.tenants.push({ id: tenantId, status: "active", kycLevel: "card", ownerName: "Trunk Tester" });
  zustand.numbers.push({
    id: `num_trunk_${zaehler}`,
    tenantId,
    e164: `+1202556${String(zaehler).padStart(4, "0")}`,
    provider: "telnyx",
    status: "active",
    providerNumberId: `pnum_trunk_${zaehler}`,
    providerAgentPhoneNumberId: `phnum_trunk_${zaehler}`,
    country: "US",
    language: "en",
    paymentIntentId: null,
    ...(belegt ? { elInboundTrunkBelegtAt: ANGELEGT_AM, elInboundTrunkZugangFp: zugangsFingerabdruck(SIP_USER) } : {}),
  });
  await store.nummernSichern(tenantId);
  return { tenantId, numberId: `num_trunk_${zaehler}`, e164: `+1202556${String(zaehler).padStart(4, "0")}` };
}

const konfig = {
  voice: {
    elevenLabsInbound: {
      enabled: true,
      tenantIds: [],
      scope: "allowlist",
      sipUser: SIP_USER,
      sipPassword: "p".repeat(32),
      initWebhookToken: "t".repeat(32),
    },
    elevenLabsOutbound: { apiKey: "key_trunk_direkt", agentId: AGENT },
  },
};

const passend = (e164) => ({
  phone_number: e164,
  assigned_agent: { agent_id: AGENT },
  inbound_trunk: { has_auth_credentials: true, username: SIP_USER, allowed_numbers: [e164] },
});

async function sweepe(registrierung, { speicher = store } = {}) {
  const zeilen = [];
  const sweep = makeTrunkSweep({
    store: speicher,
    config: konfig,
    elRead: { fetchPhoneNumber: async (kennung) => registrierung(kennung) },
    logger: { log: (zeile) => zeilen.push(zeile), error: (zeile) => zeilen.push(zeile) },
    jetzt: () => new Date(ANGELEGT_AM),
  });
  await sweep.runBootSweep();
  return zeilen;
}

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
  const { tenantId, e164 } = await mandantMitNummer();

  await mitFlushHindernis(() => sweepe(() => passend(e164)));

  const zeile = await belegInDatenbank(tenantId);
  assert.equal(new Date(zeile.el_inbound_trunk_belegt_at).toISOString(), ANGELEGT_AM);
  assert.equal(zeile.el_inbound_trunk_zugang_fp, zugangsFingerabdruck(SIP_USER));
});

test("K13: scheitert der Gesamt-Flush an einer fremden Tabelle, ist der geleerte Trunk-Beleg trotzdem in der Datenbank geleert", async () => {
  const { tenantId } = await mandantMitNummer({ belegt: true });
  assert.notEqual((await belegInDatenbank(tenantId)).el_inbound_trunk_belegt_at, null);

  await mitFlushHindernis(() => sweepe(() => ({ phone_number: "+10000000000", inbound_trunk: null })));

  assert.deepEqual(await belegInDatenbank(tenantId), { el_inbound_trunk_belegt_at: null, el_inbound_trunk_zugang_fp: null });
});

test("K13: scheitert das Schreiben eines Belegs, meldet der Lauf den Fehler statt Erfolg", async () => {
  const { tenantId, e164 } = await mandantMitNummer();
  await laufendesHermes().db.exec(`
    CREATE FUNCTION test_trunk_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER test_trunk_gesperrt BEFORE UPDATE ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}' AND NEW.el_inbound_trunk_belegt_at IS NOT NULL)
      EXECUTE FUNCTION test_trunk_gesperrt();`);

  const zeilen = await sweepe(() => passend(e164));
  await laufendesHermes().db.exec("DROP TRIGGER test_trunk_gesperrt ON number;");

  assert.equal(zeilen.at(-1), "[el-trunk] sweep fehler");
  assert.equal((await belegInDatenbank(tenantId)).el_inbound_trunk_belegt_at, null);
});
