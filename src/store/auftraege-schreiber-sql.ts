import { macheAlsGelesen, macheStand, ohneRuecksprung, type AlsGelesen, type Auswahl, type Stand } from "./nummern-schreiber-sql.ts";

type Feld = "status" | "attempts" | "lastError";
const SPALTEN: Record<Feld, string> = { status: "status", attempts: "attempts", lastError: "last_error" };
type Werte = Record<Feld, unknown>;

export interface Auftrag {
  id: string;
  tenantId: string;
  numberId: string;
  kind: string;
  idempotencyKey: string;
  createdAt: string;
  status: string;
  attempts: number;
  lastError?: string | null;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<unknown>;
}

export type Geschrieben = [Auftrag, Werte];

const FELDER: Feld[] = ["status", "attempts", "lastError"];
const FESTE_SPALTEN = 6;
const ERSTER_WERT = 3;
const spalte = (feld: Feld): string => SPALTEN[feld];

const ANLEGEN_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, idempotency_key, created_at, ${FELDER.map(spalte).join(", ")})
  VALUES ($1, $2, $3, $4, $5, $6, ${FELDER.map((feld, index) => `$${String(index + FESTE_SPALTEN + 1)}`).join(", ")})
  ON CONFLICT (id) DO UPDATE SET ${FELDER.map((feld) => `${spalte(feld)} = EXCLUDED.${spalte(feld)}`).join(", ")}
  WHERE provisioning_job.tenant_id = EXCLUDED.tenant_id`;

function werteVon(auftrag: Auftrag): Werte {
  return { status: auftrag.status, attempts: auftrag.attempts, lastError: auftrag.lastError ?? null };
}

function aendern(client: Client, { auftrag, geaendert, werte }: { auftrag: Auftrag; geaendert: Feld[]; werte: Werte }) {
  const setzen = geaendert.map((feld, index) => `${spalte(feld)} = $${String(index + ERSTER_WERT)}`).join(", ");
  return client.query(`UPDATE provisioning_job SET ${setzen} WHERE tenant_id = $1 AND id = $2`, [
    auftrag.tenantId,
    auftrag.id,
    ...geaendert.map((feld) => werte[feld]),
  ]);
}

export interface AuftraegeSchreiber extends Stand<Auftrag> {
  alsGelesen: AlsGelesen<Auftrag>;
  schreiben: (client: Client, auftraege: readonly Auftrag[], auswahl: Auswahl) => Promise<Geschrieben[]>;
  bestaetigen: (geschrieben: readonly Geschrieben[]) => void;
}

export function macheAuftraegeSchreiber(): AuftraegeSchreiber {
  const bekannt = new WeakMap<object, Werte>();
  const { geaenderte, istNeu, istOffen } = macheStand(bekannt, werteVon, FELDER);
  return {
    alsGelesen: macheAlsGelesen(bekannt, werteVon),
    istNeu,
    istOffen,
    async schreiben(client, auftraege, { tenantId, versuch = ohneRuecksprung }): Promise<Geschrieben[]> {
      const geschrieben: Geschrieben[] = [];
      for (const auftrag of auftraege.filter((zeile) => zeile.tenantId === tenantId)) {
        const werte = werteVon(auftrag);
        const geaendert = geaenderte(auftrag, werte);
        if (geaendert.length === 0) continue;
        const gelungen = await versuch(() =>
          bekannt.has(auftrag)
            ? aendern(client, { auftrag, geaendert, werte })
            : client.query(ANLEGEN_SQL, [
                auftrag.id,
                auftrag.tenantId,
                auftrag.numberId,
                auftrag.kind,
                auftrag.idempotencyKey,
                auftrag.createdAt,
                ...FELDER.map((feld) => werte[feld]),
              ]),
        );
        if (gelungen) geschrieben.push([auftrag, werte]);
      }
      return geschrieben;
    },
    bestaetigen(geschrieben: readonly Geschrieben[]): void {
      for (const [auftrag, werte] of geschrieben) bekannt.set(auftrag, werte);
    },
  };
}
