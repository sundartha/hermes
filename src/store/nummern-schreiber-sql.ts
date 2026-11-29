import { DEFAULT_PROVIDER } from "../begriffe/nummern-vergabe.ts";

const SPALTEN = Object.freeze({
  e164: "e164",
  provider: "provider",
  status: "status",
  providerNumberId: "provider_number_id",
  paymentIntentId: "payment_intent_id",
  country: "country",
  monthlyCostCents: "monthly_cost_cents",
  providerAgentPhoneNumberId: "provider_agent_phone_number_id",
  elInboundTrunkBelegtAt: "el_inbound_trunk_belegt_at",
  elInboundTrunkZugangFp: "el_inbound_trunk_zugang_fp",
});

type Feld = keyof typeof SPALTEN;
type Werte = Record<Feld, unknown>;
const FELDER = Object.keys(SPALTEN) as Feld[];

export interface Nummer extends Partial<Werte> {
  id: string;
  tenantId: string;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rowCount?: number | null }>;
}

const bekannt = new WeakMap<object, Werte>();

const alleSpalten = FELDER.map((feld) => SPALTEN[feld]).join(", ");
const alleParameter = FELDER.map((_, index) => `$${String(index + 3)}`).join(", ");
const ANLEGEN_SQL = `INSERT INTO number (id, tenant_id, ${alleSpalten}) VALUES ($1, $2, ${alleParameter})
  ON CONFLICT (id) DO UPDATE SET ${FELDER.map((feld) => `${SPALTEN[feld]} = EXCLUDED.${SPALTEN[feld]}`).join(", ")}
  WHERE number.tenant_id = EXCLUDED.tenant_id`;

function werteVon(nummer: Nummer): Werte {
  const werte = {} as Werte;
  for (const feld of FELDER) werte[feld] = nummer[feld] ?? null;
  werte.provider = nummer.provider || DEFAULT_PROVIDER;
  return werte;
}

export function nummerAlsGelesen<T extends Nummer>(nummer: T): T {
  bekannt.set(nummer, werteVon(nummer));
  return nummer;
}

async function aendern(client: Client, nummer: Nummer, geaendert: Feld[], werte: Werte): Promise<void> {
  const setzen = geaendert.map((feld, index) => `${SPALTEN[feld]} = $${String(index + 3)}`).join(", ");
  await client.query(`UPDATE number SET ${setzen} WHERE tenant_id = $1 AND id = $2`, [
    nummer.tenantId,
    nummer.id,
    ...geaendert.map((feld) => werte[feld]),
  ]);
}

export type Geschrieben = [Nummer, Werte];

export async function nummernSchreiben(client: Client, nummern: readonly Nummer[], tenantId: string): Promise<Geschrieben[]> {
  const geschrieben: Geschrieben[] = [];
  for (const nummer of nummern.filter((zeile) => zeile.tenantId === tenantId)) {
    const werte = werteVon(nummer);
    const vorher = bekannt.get(nummer);
    const geaendert = vorher ? FELDER.filter((feld) => vorher[feld] !== werte[feld]) : FELDER;
    if (geaendert.length === 0) continue;
    if (vorher) await aendern(client, nummer, geaendert, werte);
    else await client.query(ANLEGEN_SQL, [nummer.id, nummer.tenantId, ...FELDER.map((feld) => werte[feld])]);
    geschrieben.push([nummer, werte]);
  }
  return geschrieben;
}

export function nummernBestaetigen(geschrieben: readonly Geschrieben[]): void {
  for (const [nummer, werte] of geschrieben) bekannt.set(nummer, werte);
}
