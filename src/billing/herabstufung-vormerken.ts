import { herabstufungsZeitplan } from "./abo-entscheidung.ts";
import type { LaufendesAbo } from "./abo-lage.ts";
import type { priceIdForPlan } from "./subscribe.ts";

type Config = Parameters<typeof priceIdForPlan>[1];

export interface ZeitplanSchreiber {
  createSubscriptionSchedule: (subscriptionId: string) => Promise<unknown>;
  updateSubscriptionSchedule: (scheduleId: string, felder: Record<string, string>) => Promise<unknown>;
}

export async function schreibeHerabstufung({
  billing,
  config,
  laufend,
  plan,
}: {
  billing: ZeitplanSchreiber;
  config: Config;
  laufend: LaufendesAbo;
  plan: string;
}): Promise<void> {
  const vorhanden = laufend.abo.schedule ?? (await billing.createSubscriptionSchedule(laufend.stand.aboKennung));
  const { id, felder } = herabstufungsZeitplan({ laufend, plan, zeitplan: vorhanden, config });
  await billing.updateSubscriptionSchedule(id, felder);
}
