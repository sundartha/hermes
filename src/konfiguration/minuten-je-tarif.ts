import type { umgebungMit } from "./umgebung.ts";

interface MinutenEnv {
  MINUTEN_STARTER?: string | undefined;
  MINUTEN_BESTAND_STARTER?: string | undefined;
  MINUTEN_PLUS?: string | undefined;
  MINUTEN_PRO?: string | undefined;
  STRIPE_STARTER_PRICE_ID?: string | undefined;
}

export interface MinutenJeTarif {
  starter: number | undefined;
  plus: number | undefined;
  business: number | undefined;
  starterAlterPreis?: { minuten: number; verkaufterPreis: string | undefined } | undefined;
}

const MINUTEN_MIN = 0;

export function minutenJeTarif(
  env: MinutenEnv,
  { csvEnv, numEnv }: Pick<ReturnType<typeof umgebungMit>, "csvEnv" | "numEnv">,
): MinutenJeTarif {
  const alterPreis = numEnv("MINUTEN_BESTAND_STARTER", env.MINUTEN_BESTAND_STARTER ?? "", { min: MINUTEN_MIN });
  return {
    starter: numEnv("MINUTEN_STARTER", env.MINUTEN_STARTER ?? "", { min: MINUTEN_MIN }),
    plus: numEnv("MINUTEN_PLUS", env.MINUTEN_PLUS ?? "", { min: MINUTEN_MIN }),
    business: numEnv("MINUTEN_PRO", env.MINUTEN_PRO ?? "", { min: MINUTEN_MIN }),
    starterAlterPreis:
      alterPreis === undefined ? undefined : { minuten: alterPreis, verkaufterPreis: csvEnv(env.STRIPE_STARTER_PRICE_ID)[0] },
  };
}
