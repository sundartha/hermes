import { NANOSEKUNDEN_JE_MS } from "./betriebsmessung.ts";
import type { Telemetrie } from "./telemetrie.ts";
import type { NextFunction, Request, Response } from "express";

const UNBEKANNT = "unbekannt";

function routenMuster(req: { route?: { path?: unknown } }) {
  const pfad = req.route?.path;
  return typeof pfad === "string" ? pfad : UNBEKANNT;
}

export function anfrageMessung(telemetrie: Telemetrie): (req: Request, res: Response, next: NextFunction) => void {
  return function anfrageMessungMiddleware(req: Request, res: Response, next: NextFunction) {
    if (!telemetrie.aktiv) {
      next();
      return;
    }
    const beginn = process.hrtime.bigint();
    res.once("close", () => {
      const dauerMs = Number(process.hrtime.bigint() - beginn) / NANOSEKUNDEN_JE_MS;
      telemetrie.messeAnfrage({ route: routenMuster(req), method: req.method, status: res.statusCode, dauerMs });
    });
    next();
  };
}
