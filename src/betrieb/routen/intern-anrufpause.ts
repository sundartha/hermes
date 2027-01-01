import { Router, type Response } from "express";
import { ANRUFPAUSE_PATH } from "../../begriffe/eingang.ts";
import { z } from "zod";
import { audit, anrufpauseGilt, pruefeKoerper, HTTP_SERVICE_UNAVAILABLE, antworteFehler, type PausenSpeicher } from "../../utils/eingang.ts";
import { deployTokenAbgewiesen } from "./intern-anrufe-laufend.ts";

const NICHT_GESPEICHERT = "persist_failed";

const PAUSEN_KOERPER = z.object({ an: z.boolean() }).strict();

type Pausenschalter = PausenSpeicher & { setzeAnrufpause: (an: boolean) => Promise<unknown> };

async function umschalten(store: Pausenschalter, an: boolean, res: Response): Promise<unknown> {
  try {
    await store.setzeAnrufpause(an);
  } catch {
    audit("anrufpause_fehlgeschlagen", null, `an=${String(an)}`);
    return antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_GESPEICHERT);
  }
  audit("anrufpause_gesetzt", null, `an=${String(an)}`);
  return res.json({ an });
}

export function makeInternAnrufpauseRoutes({
  config,
  store,
}: {
  config: Parameters<typeof deployTokenAbgewiesen>[0];
  store: Pausenschalter;
}): Router {
  const router = Router();

  router.get(ANRUFPAUSE_PATH, (req, res, next) => {
    if (deployTokenAbgewiesen(config, req, res)) return;
    anrufpauseGilt(store).then((an) => res.json({ an }), next);
  });

  router.post(ANRUFPAUSE_PATH, (req, res, next) => {
    if (deployTokenAbgewiesen(config, req, res)) return;
    const koerper = pruefeKoerper(res, { schema: PAUSEN_KOERPER }, req.body);
    if (koerper === undefined) return;
    umschalten(store, koerper.an, res).catch(next);
  });

  return router;
}
