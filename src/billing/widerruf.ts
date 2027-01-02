import type { Express, RequestHandler } from "express";
import type { Kundenkontext } from "../begriffe/eingang.ts";
import type { ZaehleVersuch } from "../utils/eingang.ts";
import { makeWiderrufAblage, type Runner } from "./widerruf-ablage.ts";
import { makeWiderrufRoutes, type KundenAngaben } from "./routen/widerruf.ts";
import { widerrufLauf, type ZustellDienste } from "./widerruf-zustellung.ts";

const KEIN_MAILVERSAND: ZustellDienste["mailer"] = {
  sendMail: () =>
    Promise.reject(Object.assign(new Error("Mailversand nicht eingerichtet"), { code: "mail_not_configured" })),
};

interface Speicher {
  tenantSubscription: ZustellDienste["leseAbo"];
  tenantContext: (tenantId: string) => Promise<Pick<Kundenkontext, "ownerName">>;
}

export function mountWiderruf({
  app,
  runner,
  store,
  mailer,
  zaehleVersuch,
  webAuthPendingMw,
  abrufeJeMinute,
}: {
  webAuthPendingMw: RequestHandler;
  abrufeJeMinute: number;
  mailer: ZustellDienste["mailer"] | null;
  app: Express;
  runner: Runner;
  store: Speicher;
  zaehleVersuch: ZaehleVersuch;
}): () => Promise<void> {
  const dienste: ZustellDienste = {
    ablage: makeWiderrufAblage(runner),
    leseAbo: (tenantId) => store.tenantSubscription(tenantId),
    mailer: mailer ?? KEIN_MAILVERSAND,
  };
  const lese = async (tenantId: string): Promise<KundenAngaben> => ({
    ownerName: (await store.tenantContext(tenantId)).ownerName,
    planSlug: (await store.tenantSubscription(tenantId)).planSlug,
  });
  app.use(makeWiderrufRoutes({ dienste, zaehleVersuch, angaben: { webAuthPendingMw, abrufeJeMinute, lese } }));
  return () => widerrufLauf(dienste);
}
