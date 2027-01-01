import { Router } from "express";
import { HTTP_SERVICE_UNAVAILABLE } from "./http.ts";
import {
  SCHADEN_EVENT_LOOP,
  SCHADEN_POOL,
  gemeldeterSchaden,
  macheStauPruefung,
  starteLoopWache,
} from "./lokale-gesundheit.ts";
import { monotonMs } from "./zeitquelle.ts";

const HEALTHZ_PATH = "/healthz";

const HEALTHZ_SCHWELLEN = Object.freeze({
  taktMs: 500,
  taktJeFenster: 20,
  loopGrenzeMs: 2000,
  loopFensterFolge: 6,
  poolStauMs: 300_000,
});

const MONOTONE_UHR = () => monotonMs();

interface Fruehwarnung {
  webhooksAbgewiesen: number;
  anrufeUeberHoechstdauer: number;
}

interface Abhaengigkeiten {
  config: { server: { deployedCommit: string }; telemetry?: { telemetryInstanceId: string } };
  poolZustand?: Parameters<typeof macheStauPruefung>[0]["zustand"];
  schwellen?: typeof HEALTHZ_SCHWELLEN;
  uhr?: () => number;
  zeitplaene?: () => Promise<string[]>;
  fruehwarnung?: () => Fruehwarnung | Promise<Fruehwarnung>;
}

function macheFruehwarnungsFelder(): (stand: Fruehwarnung) => Partial<Fruehwarnung> {
  let zuletztGeloggt: string | null = null;
  return ({ webhooksAbgewiesen, anrufeUeberHoechstdauer }) => {
    if (webhooksAbgewiesen === 0 && anrufeUeberHoechstdauer === 0) {
      zuletztGeloggt = null;
      return {};
    }
    const zeile = `[fruehwarnung] webhooksAbgewiesen=${String(webhooksAbgewiesen)} anrufeUeberHoechstdauer=${String(anrufeUeberHoechstdauer)}`;
    if (zeile !== zuletztGeloggt) console.error(zeile);
    zuletztGeloggt = zeile;
    const felder: Partial<Fruehwarnung> = {};
    if (webhooksAbgewiesen > 0) felder.webhooksAbgewiesen = webhooksAbgewiesen;
    if (anrufeUeberHoechstdauer > 0) felder.anrufeUeberHoechstdauer = anrufeUeberHoechstdauer;
    return felder;
  };
}

export function makeHealthzRoutes({
  config,
  poolZustand,
  schwellen = HEALTHZ_SCHWELLEN,
  uhr = MONOTONE_UHR,
  zeitplaene = () => Promise.resolve([]),
  fruehwarnung = () => ({ webhooksAbgewiesen: 0, anrufeUeberHoechstdauer: 0 }),
}: Abhaengigkeiten): Router {
  const router = Router();
  const fruehwarnungsFelder = macheFruehwarnungsFelder();
  const loopFestgefahren = starteLoopWache({
    taktMs: schwellen.taktMs,
    taktJeFenster: schwellen.taktJeFenster,
    grenzeMs: schwellen.loopGrenzeMs,
    fensterFolge: schwellen.loopFensterFolge,
    uhr,
  });
  const poolGestaut = macheStauPruefung({ zustand: poolZustand, grenzeMs: schwellen.poolStauMs, uhr });

  function schaden(): string | null {
    const gemeldet = gemeldeterSchaden();
    if (gemeldet) return gemeldet;
    if (loopFestgefahren()) return SCHADEN_EVENT_LOOP;
    return poolGestaut() ? SCHADEN_POOL : null;
  }

  router.get(HEALTHZ_PATH, (_req, res, next) => {
    const commit = config.server.deployedCommit;
    const grund = schaden();
    const gesund = grund === null;
    if (!gesund) {
      res.status(HTTP_SERVICE_UNAVAILABLE).json({ ok: gesund, schaden: grund, commit });
      return;
    }
    zeitplaene()
      .then(async (ueberfaellig) => {
        const warnung = fruehwarnungsFelder(await fruehwarnung());
        if (ueberfaellig.length > 0) console.error(`[zeitplan] Herzschlag überfällig: ${ueberfaellig.join(", ")}`);
        const felder = ueberfaellig.length > 0 ? { zeitplaeneUeberfaellig: ueberfaellig.length } : {};
        const instanz = config.telemetry?.telemetryInstanceId;
        res.json({ ok: true, commit, instanz, ...felder, ...warnung });
      })
      .catch(next);
  });

  return router;
}
