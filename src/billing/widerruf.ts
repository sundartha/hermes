import type { Express } from "express";
import { makeWiderrufAblage, type Runner } from "./widerruf-ablage.ts";
import { makeWiderrufRoutes } from "./widerruf-route.ts";
import type { ZustellDienste } from "./widerruf-zustellung.ts";

export function mountWiderruf({
  app,
  runner,
  mailer,
  publicUrl,
  versucheJeFenster,
}: Omit<ZustellDienste, "ablage"> & { app: Express; runner: Runner; versucheJeFenster: number }): void {
  const dienste: ZustellDienste = { ablage: makeWiderrufAblage(runner), mailer, publicUrl };
  app.use(makeWiderrufRoutes({ dienste, versucheJeFenster }));
}
