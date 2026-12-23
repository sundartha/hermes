import { NUMBER_SWAP_JOB } from "../../src/begriffe/nummern-vergabe.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const NUMMER_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id, provider_agent_phone_number_id, country, monthly_cost_cents)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;
const SPUR_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at)
  VALUES ($1, $2, $3, '${NUMBER_SWAP_JOB}', 'done', $4, 1, $5)`;
const ZEILE_SQL = "SELECT status, e164, provider_agent_phone_number_id FROM number WHERE id = $1";
const BINDUNG_SQL = `INSERT INTO platform_number_use (id, e164, purpose, provider, tenant_id)
  VALUES ($1, $2, $3, 'telnyx', $4)`;
const NUMMER_VORGABEN = {
  e164: null,
  provider: "telnyx",
  status: "active",
  providerNumberId: null,
  providerAgentPhoneNumberId: null,
  country: null,
  monthlyCostCents: null,
};

const kontext = (db, tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);

export async function nummerEinfuegen(db, eingabe) {
  const nummer = { ...NUMMER_VORGABEN, ...eingabe };
  await kontext(db, nummer.tenantId);
  await db.query(NUMMER_SQL, [
    nummer.id,
    nummer.tenantId,
    nummer.e164,
    nummer.provider,
    nummer.status,
    nummer.providerNumberId,
    nummer.providerAgentPhoneNumberId,
    nummer.country,
    nummer.monthlyCostCents,
  ]);
}

const SPALTE_JE_FELD = { status: "status", e164: "e164" };

export async function nummerAendern(db, { id, tenantId, ...felder }) {
  const namen = Object.keys(felder);
  const zuweisungen = namen.map((name, stelle) => `${SPALTE_JE_FELD[name]} = $${stelle + 2}`).join(", ");
  await kontext(db, tenantId);
  await db.query(`UPDATE number SET ${zuweisungen} WHERE id = $1`, [id, ...namen.map((name) => felder[name])]);
}

export async function bindungEinfuegen(db, { id, e164, purpose = "ani_override", tenantId = null }) {
  await db.query(BINDUNG_SQL, [id, e164, purpose, tenantId]);
}

export async function tauschspurEinfuegen(db, { tenantId, alt, ersatz, createdAt }) {
  await kontext(db, tenantId);
  await db.query(SPUR_SQL, [`job_tausch_${ersatz}`, tenantId, ersatz, `tausch_${alt}`, createdAt]);
}

export async function speicherMitNummern({ mandanten = [], nummern = [], bindungen = [] }) {
  const { store, db, runner } = await makePgTestStore();
  for (const tenantId of new Set([...mandanten, ...nummern.map((nummer) => nummer.tenantId)])) await legeMandantAn(store, tenantId);
  for (const nummer of nummern) await nummerEinfuegen(db, nummer);
  for (const bindung of bindungen) await bindungEinfuegen(db, bindung);
  await store.init();
  async function nummernzeile(id) {
    const [zeile] = (await db.query(ZEILE_SQL, [id])).rows;
    return zeile ?? null;
  }
  return { store, db, runner, nummernzeile };
}
