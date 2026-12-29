import { MS_PER_SECOND, ok, type Ergebnis, jetztMs } from "../utils/eingang.ts";
import { wechselbetragAus, wechselvorschauWeg, type Wechselvorschau } from "./abo-entscheidung.ts";
import { gebuchtesAbo } from "./abo-stand.ts";
import { gutschriftFuer, type GutschriftAbhaengigkeiten } from "./wechselgutschrift-lesen.ts";

export async function wechselvorschauFuer({
  store,
  billing,
  config,
  tenant,
  customerId,
  plan,
}: Parameters<typeof gebuchtesAbo>[0] & GutschriftAbhaengigkeiten & { plan: string }): Promise<Ergebnis<Wechselvorschau>> {
  const gelesen = await gebuchtesAbo({ billing, config, customerId });
  if (!gelesen.ok) return gelesen;
  const prorationDate = Math.floor(jetztMs() / MS_PER_SECOND);
  const weg = wechselvorschauWeg({ laufend: gelesen.wert, plan, config, jetzt: prorationDate });
  if (!weg.ok) return weg;
  if ("vorschau" in weg.wert) return ok(weg.wert.vorschau);
  const { erfragen } = weg.wert;
  const { kunde } = gelesen.wert;
  const gutschrift = await gutschriftFuer({ store, billing, config, tenant }, { laufend: gelesen.wert, kunde, prorationDate });
  if (!gutschrift.ok) return gutschrift;
  const antwort = await billing.previewPlanChange({ ...erfragen, gutschrift: gutschrift.wert });
  return ok(wechselbetragAus(antwort, { abo: erfragen.abo, prorationDate, creditCents: gutschrift.wert.cents }));
}
