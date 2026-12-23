import { randomUUID } from "node:crypto";
import { provisionNumber, type KaufNummer, type KaufSchreiben } from "./onboarding.ts";
import { NUMBER_STATUS } from "../begriffe/nummern.ts";
import { KAUF_LAEUFT_STATUS } from "../begriffe/nummern-vergabe.ts";

type ProvisionArgs = Parameters<typeof provisionNumber>;
type ProvisionDeps = ProvisionArgs[1];
type ProvisionAuftrag = ProvisionArgs extends [unknown, unknown, infer Auftrag] ? Auftrag : never;

interface KaufAnspruchEingabe {
  tenantId: string;
  numberId: string;
  lauf: string;
}

export interface Nummernkauf extends KaufSchreiben {
  kaufBeanspruchen: (eingabe: KaufAnspruchEingabe) => Promise<boolean>;
  kaufFreigeben: (eingabe: KaufAnspruchEingabe) => Promise<void>;
}

interface ProvisionJob {
  payload: { numberId: string };
}

type ProvisionDepsMitOpts = ProvisionDeps & {
  number: KaufNummer | null;
  opts: Omit<ProvisionAuftrag, "number" | "lauf">;
};

type ProvisionErgebnis = { skipped: true; status: string | null } | { number: KaufNummer };

export async function mitKaufAnspruch<T>(
  nummernkauf: Nummernkauf,
  { tenantId, numberId }: { tenantId: string; numberId: string },
  arbeit: (lauf: string) => Promise<T>,
): Promise<T | { skipped: true; status: string }> {
  const eingabe = { tenantId, numberId, lauf: randomUUID() };
  if (!(await nummernkauf.kaufBeanspruchen(eingabe))) return { skipped: true, status: KAUF_LAEUFT_STATUS };
  try {
    return await arbeit(eingabe.lauf);
  } finally {
    await nummernkauf.kaufFreigeben(eingabe);
  }
}

export async function handleProvisionJob(
  nummernkauf: Nummernkauf,
  job: ProvisionJob,
  { opts, number, ...deps }: ProvisionDepsMitOpts,
): Promise<ProvisionErgebnis> {
  const { numberId } = job.payload;
  if (number?.status !== NUMBER_STATUS.PROVISIONING)
    return { skipped: true, status: number?.status ?? null };
  const ergebnis = await mitKaufAnspruch(nummernkauf, { tenantId: number.tenantId, numberId }, (lauf) =>
    provisionNumber(nummernkauf, deps, { number, lauf, ...opts }),
  );
  if ("skipped" in ergebnis) return ergebnis;
  if (ergebnis.status !== NUMBER_STATUS.ACTIVE) return { skipped: true, status: ergebnis.status };
  return { number: ergebnis };
}
