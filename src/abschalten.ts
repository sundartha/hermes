import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { fehlerText, loescheWecker, stelleWecker } from "./utils/eingang.ts";

const TEILFRIST_ANTEIL = 0.8;

interface Zaehler {
  offen: () => number;
  warteBis: (teilfristMs: number) => Promise<boolean>;
}

interface Abschlusszaehler extends Zaehler {
  umhuelle: <Argumente extends unknown[], Ergebnis>(
    finishCall: (...args: Argumente) => Promise<Ergebnis>,
  ) => (...args: Argumente) => Promise<Ergebnis>;
}

interface AbschaltbarerServer extends Pick<Server, "close" | "closeAllConnections"> {
  on?: (ereignis: "request", beiAnfrage: (req: IncomingMessage, res: ServerResponse) => void) => unknown;
  closeIdleConnections?: Server["closeIdleConnections"];
}

type Melder = (zeile: string) => void;

interface QueueStopp {
  stopQueue: () => Promise<unknown>;
  teilfristMs: number;
  log: Melder;
  logError: Melder;
}

interface Abschaltteile {
  httpServer: AbschaltbarerServer;
  store: { schreibvorgaengeAbwarten: (bis: Promise<unknown>) => Promise<unknown> };
  config: { server: { shutdownDrainTimeoutMs: number } };
  releaseLongPolls?: () => void;
  stopQueue?: QueueStopp["stopQueue"];
  abschaltweiche?: { einschalten: () => void };
  abschluesse?: Zaehler;
  instanzTakt?: { stoppen: () => Promise<unknown>; abmelden: () => Promise<unknown> };
  exit?: (code: number) => void;
  log?: Melder;
  logError?: Melder;
}

function zaehleOffeneAnfragen(httpServer: AbschaltbarerServer): Zaehler {
  let offen = 0;
  let wennLeer: (() => void) | null = null;
  if (typeof httpServer.on === "function") {
    httpServer.on("request", (req, res) => {
      if (res.writableEnded) return;
      offen += 1;
      res.once("close", () => {
        offen -= 1;
        if (offen === 0 && wennLeer) wennLeer();
      });
    });
  }
  return {
    offen: () => offen,
    warteBis: (teilfristMs) => {
      if (offen === 0) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        stelleWecker(() => {
          resolve(true);
        }, teilfristMs).unref();
        wennLeer = () => {
          resolve(false);
        };
      });
    },
  };
}

export function zaehleAbschluesse(): Abschlusszaehler {
  let offen = 0;
  let wennLeer: (() => void) | null = null;
  return {
    offen: () => offen,
    umhuelle:
      (finishCall) =>
      async (...args) => {
        offen += 1;
        try {
          return await finishCall(...args);
        } finally {
          offen -= 1;
          if (offen === 0 && wennLeer) wennLeer();
        }
      },
    warteBis: (teilfristMs) => {
      if (offen === 0) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        stelleWecker(() => {
          resolve(true);
        }, teilfristMs).unref();
        wennLeer = () => {
          resolve(false);
        };
      });
    },
  };
}

const FRIST_ABGELAUFEN = Symbol("frist-abgelaufen");

async function stoppeQueueInnerhalbFrist({ stopQueue, teilfristMs, log, logError }: QueueStopp): Promise<void> {
  let uhr: NodeJS.Timeout | undefined;
  const frist = new Promise<symbol>((resolve) => {
    uhr = stelleWecker(() => {
      resolve(FRIST_ABGELAUFEN);
    }, teilfristMs);
    uhr.unref();
  });
  try {
    const ergebnis = await Promise.race([stopQueue(), frist]);
    if (ergebnis === FRIST_ABGELAUFEN)
      log("[shutdown] Warteschlange nicht rechtzeitig gestoppt - weiter mit den Schreibvorgängen");
    else if (ergebnis) log("[shutdown] Warteschlange gestoppt");
  } catch (err) {
    logError(`[shutdown] Warteschlange-Stopp fehlgeschlagen: ${fehlerText(err)}`);
  } finally {
    loescheWecker(uhr);
  }
}

export function makeGracefulShutdown({
  httpServer,
  store,
  config,
  releaseLongPolls = () => undefined,
  stopQueue = () => Promise.resolve(false),
  abschaltweiche = { einschalten: () => undefined },
  abschluesse = zaehleAbschluesse(),
  instanzTakt = { stoppen: () => Promise.resolve(), abmelden: () => Promise.resolve() },
  exit = (code) => process.exit(code),
  log = console.log,
  logError = console.error,
}: Abschaltteile): (signal: string) => Promise<void> {
  let shuttingDown = false;
  const zaehler = zaehleOffeneAnfragen(httpServer);
  async function stoppeZulauf(teilfristMs: number): Promise<void> {
    const queueGestoppt = stoppeQueueInnerhalbFrist({ stopQueue, teilfristMs, log, logError });
    abschaltweiche.einschalten();
    releaseLongPolls();
    const [teilfristAbgelaufen, abschlussFristAbgelaufen] = await Promise.all([
      zaehler.warteBis(teilfristMs),
      abschluesse.warteBis(teilfristMs),
    ]);
    if (abschlussFristAbgelaufen)
      log(`[shutdown] Teilfrist abgelaufen - ${String(abschluesse.offen())} laufende Abschlüsse nicht abgewartet`);
    if (teilfristAbgelaufen)
      log(`[shutdown] Teilfrist abgelaufen - ${String(zaehler.offen())} offene Anfragen abgebrochen`);
    httpServer.close(() => undefined);
    if (typeof httpServer.closeIdleConnections === "function") httpServer.closeIdleConnections();
    if (teilfristAbgelaufen) httpServer.closeAllConnections();
    await queueGestoppt;
    await instanzTakt.stoppen();
  }
  return async function gracefulShutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`[shutdown] Signal ${signal} - draine in-flight Requests, dann laufende Schreibvorgänge`);
    stelleWecker(() => {
      log("[shutdown] Gesamtfrist abgelaufen - Exit 1");
      exit(1);
    }, config.server.shutdownDrainTimeoutMs).unref();
    const teilfristMs = Math.floor(config.server.shutdownDrainTimeoutMs * TEILFRIST_ANTEIL);
    const ablauf = stoppeZulauf(teilfristMs);
    const geschrieben = store.schreibvorgaengeAbwarten(ablauf).then(
      () => null,
      (err: unknown) => err,
    );
    await ablauf;
    const schreibFehler = await geschrieben;
    if (schreibFehler) {
      logError(
        `[shutdown] Schreibvorgang FEHLGESCHLAGEN - Datenverlust moeglich: ${fehlerText(schreibFehler)}`,
      );
      exit(1);
      return;
    }
    log("[shutdown] Alle Schreibvorgänge abgeschlossen");
    await instanzTakt.abmelden();
    exit(0);
  };
}
