import { Router } from "express";
import { ANRUFPAUSE_PATH } from "../begriffe/betriebswege.ts";
import { z } from "zod";
import { audit } from "../util.ts";
import { deployTokenAbgewiesen } from "./intern-anrufe-laufend.js";
import { anrufpauseGilt } from "../utils/anrufpause.ts";
import { pruefeKoerper } from "../utils/eingabe-pruefen.ts";
import { HTTP_SERVICE_UNAVAILABLE, antworteFehler } from "../utils/http.ts";

const NICHT_GESPEICHERT = "persist_failed";

const PAUSEN_KOERPER = z.object({ an: z.boolean() }).strict();

async function umschalten(store, an, res) {
  try {
    await store.setzeAnrufpause(an);
  } catch {
    audit("anrufpause_fehlgeschlagen", null, `an=${an}`);
    return antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_GESPEICHERT);
  }
  audit("anrufpause_gesetzt", null, `an=${an}`);
  return res.json({ an });
}

export function makeInternAnrufpauseRoutes({ config, store }) {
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
