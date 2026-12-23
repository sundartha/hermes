import type { Express } from "express";
import { speicherBereiche } from "../store.js";
import { makeWiderrufAblage, type Runner } from "./widerruf-ablage.ts";
import { makeWiderrufRoutes } from "./widerruf-route.ts";
import { widerrufLauf, type ZustellDienste } from "./widerruf-zustellung.ts";

interface Bereiche {
  konto: { tenantSubscription: ZustellDienste["leseAbo"] };
}

export function mountWiderruf({
  app,
  runner,
  store,
  mailer,
  publicUrl,
  versucheJeFenster,
}: Pick<ZustellDienste, "mailer" | "publicUrl"> & {
  app: Express;
  runner: Runner;
  store: unknown;
  versucheJeFenster: number;
}): () => Promise<void> {
  const { konto }: Bereiche = speicherBereiche(store);
  const dienste: ZustellDienste = {
    ablage: makeWiderrufAblage(runner),
    leseAbo: (tenantId) => konto.tenantSubscription(tenantId),
    mailer,
    publicUrl,
  };
  app.use(makeWiderrufRoutes({ dienste, versucheJeFenster }));
  return () => widerrufLauf(dienste);
}
