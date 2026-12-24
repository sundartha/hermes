import type { Express } from "express";
import { speicherBereiche } from "../store.js";
import { makeWiderrufAblage, type Runner } from "./widerruf-ablage.ts";
import { makeWiderrufRoutes } from "./widerruf-route.ts";
import { widerrufLauf, type ZustellDienste } from "./widerruf-zustellung.ts";

const KEIN_MAILVERSAND: ZustellDienste["mailer"] = {
  sendMail: () =>
    Promise.reject(Object.assign(new Error("Mailversand nicht eingerichtet"), { code: "mail_not_configured" })),
};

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
}: Pick<ZustellDienste, "publicUrl"> & {
  mailer: ZustellDienste["mailer"] | null;
  app: Express;
  runner: Runner;
  store: unknown;
  versucheJeFenster: number;
}): () => Promise<void> {
  const { konto }: Bereiche = speicherBereiche(store);
  const dienste: ZustellDienste = {
    ablage: makeWiderrufAblage(runner),
    leseAbo: (tenantId) => konto.tenantSubscription(tenantId),
    mailer: mailer ?? KEIN_MAILVERSAND,
    publicUrl,
  };
  app.use(makeWiderrufRoutes({ dienste, versucheJeFenster }));
  return () => widerrufLauf(dienste);
}
