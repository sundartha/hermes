import { randomUUID } from "node:crypto";
import { findNumber, kaufAnspruchVon } from "../store.js";
import { provisionNumber } from "../onboarding.ts";
import { NUMBER_STATUS } from "../begriffe/nummern.ts";
import { KAUF_LAEUFT_STATUS } from "../begriffe/nummern-vergabe.ts";

type ProvisionArgs = Parameters<typeof provisionNumber>;
type ProvisionState = ProvisionArgs[0];
type ProvisionDeps = ProvisionArgs[1];
type ProvisionAuftrag = ProvisionArgs extends [unknown, unknown, infer Auftrag] ? Auftrag : never;
type ProvisionNumber = Awaited<ReturnType<typeof provisionNumber>>;

interface ProvisionJob {
  payload: { numberId: string };
}

type ProvisionDepsMitOpts = ProvisionDeps & { opts: Omit<ProvisionAuftrag, "numberId"> };

type ProvisionErgebnis = { skipped: true; status: string | null } | { number: ProvisionNumber };

export async function mitKaufAnspruch<T>(
  state: ProvisionState,
  { tenantId, numberId }: { tenantId: string; numberId: string },
  arbeit: () => Promise<T>,
): Promise<T | { skipped: true; status: string }> {
  const anspruch = kaufAnspruchVon(state);
  if (!anspruch) return arbeit();
  const eingabe = { tenantId, numberId, lauf: randomUUID() };
  if (!(await anspruch.beanspruchen(eingabe))) return { skipped: true, status: KAUF_LAEUFT_STATUS };
  try {
    return await arbeit();
  } finally {
    await anspruch.freigeben(eingabe);
  }
}

export async function handleProvisionJob(
  state: ProvisionState,
  job: ProvisionJob,
  { opts, ...deps }: ProvisionDepsMitOpts,
): Promise<ProvisionErgebnis> {
  const { numberId } = job.payload;
  const number = findNumber(state, numberId);
  if (number?.status !== NUMBER_STATUS.REQUESTED && number?.status !== NUMBER_STATUS.PROVISIONING)
    return { skipped: true, status: number?.status ?? null };
  const ergebnis = await mitKaufAnspruch(state, { tenantId: number.tenantId, numberId }, () =>
    provisionNumber(state, deps, { numberId, ...opts }),
  );
  if ("skipped" in ergebnis) return ergebnis;
  if (ergebnis.status !== NUMBER_STATUS.ACTIVE) return { skipped: true, status: ergebnis.status };
  return { number: ergebnis };
}
