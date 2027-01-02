import { Router } from "express";
import { antworteFehler, HTTP_SERVICE_UNAVAILABLE } from "../../utils/eingang.ts";
import { meldeMinutenverbrauchFehler, type Minutenverbrauch } from "../minutenverbrauch.ts";

const MINUTENVERBRAUCH_PATH = "/api/minutenverbrauch";
const NICHT_VERFUEGBAR = "nicht_verfuegbar";

export function makeMinutenverbrauchRoutes(minutenverbrauch: Minutenverbrauch): Router {
  const router = Router();

  router.get(MINUTENVERBRAUCH_PATH, (_req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    const nichtVerfuegbar = () => antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, NICHT_VERFUEGBAR);
    minutenverbrauch
      .lies()
      .then((uebersicht) => (uebersicht ? res.json(uebersicht) : nichtVerfuegbar()))
      .catch((fehler: unknown) => {
        meldeMinutenverbrauchFehler(fehler);
        nichtVerfuegbar();
      });
  });

  return router;
}
