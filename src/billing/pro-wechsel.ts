import { MS_PER_SECOND, ok, type Ergebnis, jetztMs } from "../utils/eingang.ts";
import { proVorschauWeg, wechselbetragAus, type ProVorschau } from "./abo-entscheidung.ts";
import { gebuchtesAbo } from "./abo-stand.ts";

export async function proVorschauFuer({
  billing,
  config,
  customerId,
}: Parameters<typeof gebuchtesAbo>[0]): Promise<Ergebnis<ProVorschau>> {
  const gelesen = await gebuchtesAbo({ billing, config, customerId });
  if (!gelesen.ok) return gelesen;
  const prorationDate = Math.floor(jetztMs() / MS_PER_SECOND);
  const weg = proVorschauWeg({ laufend: gelesen.wert, config, jetzt: prorationDate });
  if (!weg.ok) return weg;
  if ("vorschau" in weg.wert) return ok(weg.wert.vorschau);
  const { erfragen } = weg.wert;
  const antwort = await billing.previewPlanChange({ ...erfragen, prorationDate });
  return ok(wechselbetragAus(antwort, { abo: erfragen.abo, prorationDate }));
}
