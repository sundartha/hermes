import type { umgebungMit } from "./umgebung.ts";

interface MinutenEnv {
  MINUTEN_STARTER?: string | undefined;
  MINUTEN_PLUS?: string | undefined;
  MINUTEN_PRO?: string | undefined;
}

export interface MinutenJeTarif {
  starter: number | undefined;
  plus: number | undefined;
  business: number | undefined;
}

const MINUTEN_MIN = 0;

export function minutenJeTarif(
  env: MinutenEnv,
  { numEnv }: Pick<ReturnType<typeof umgebungMit>, "numEnv">,
): MinutenJeTarif {
  return {
    starter: numEnv("MINUTEN_STARTER", env.MINUTEN_STARTER ?? "", { min: MINUTEN_MIN }),
    plus: numEnv("MINUTEN_PLUS", env.MINUTEN_PLUS ?? "", { min: MINUTEN_MIN }),
    business: numEnv("MINUTEN_PRO", env.MINUTEN_PRO ?? "", { min: MINUTEN_MIN }),
  };
}
