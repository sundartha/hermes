import type { umgebungMit } from "./umgebung.ts";

interface MinutenEnv {
  MINUTEN_STARTER?: string | undefined;
  MINUTEN_PLUS?: string | undefined;
  MINUTEN_PRO?: string | undefined;
  STRIPE_STARTER_PRICE_ID?: string | undefined;
  STRIPE_PLUS_PRICE_ID?: string | undefined;
  STRIPE_BUSINESS_PRICE_ID?: string | undefined;
}

interface MinutenJePreis {
  minuten: number[];
  preise: string[];
}

export interface MinutenJeTarif {
  starter: MinutenJePreis;
  plus: MinutenJePreis;
  business: MinutenJePreis;
}

const MINUTEN_MIN = 0;

export function minutenJeTarif(
  env: MinutenEnv,
  { csvEnv, zahlenListeEnv }: Pick<ReturnType<typeof umgebungMit>, "csvEnv" | "zahlenListeEnv">,
): MinutenJeTarif {
  return {
    starter: {
      minuten: zahlenListeEnv("MINUTEN_STARTER", env.MINUTEN_STARTER ?? "", { min: MINUTEN_MIN }),
      preise: csvEnv(env.STRIPE_STARTER_PRICE_ID),
    },
    plus: {
      minuten: zahlenListeEnv("MINUTEN_PLUS", env.MINUTEN_PLUS ?? "", { min: MINUTEN_MIN }),
      preise: csvEnv(env.STRIPE_PLUS_PRICE_ID),
    },
    business: {
      minuten: zahlenListeEnv("MINUTEN_PRO", env.MINUTEN_PRO ?? "", { min: MINUTEN_MIN }),
      preise: csvEnv(env.STRIPE_BUSINESS_PRICE_ID),
    },
  };
}
