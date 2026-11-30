import { NANOSEKUNDEN_JE_MS } from "./betriebsmessung.ts";
import type { Telemetrie } from "./telemetrie.ts";
import type { NextFunction, Request, Response } from "express";

const UNBEKANNT = "unbekannt";

const ANDERE = "andere";
const MAX_MUSTER_OHNE_ROUTE = 50;
const MAX_SEGMENTE = 3;
const PLATZHALTER = ":id";
const KURZ_SEGMENT = /^[A-Za-z_-]{1,15}$/;
const NAME_SEGMENT = /^[A-Za-z_.-]{1,40}$/;
const TOKEN_STRECKE = /[A-Za-z0-9_-]{16,}/;

function segmentMuster(segment: string) {
  if (KURZ_SEGMENT.test(segment)) return segment;
  if (!NAME_SEGMENT.test(segment) || TOKEN_STRECKE.test(segment)) return PLATZHALTER;
  return segment;
}

function pfadMuster(url: unknown) {
  if (typeof url !== "string") return UNBEKANNT;
  const pfad = url.split(/[?#]/)[0] ?? "";
  const segmente = pfad.split("/").filter(Boolean);
  const abgebildet = segmente.map(segmentMuster);
  const gezeigt = abgebildet.slice(0, MAX_SEGMENTE);
  const rest = abgebildet.slice(MAX_SEGMENTE);
  if (rest.length === 1 && rest[0] === PLATZHALTER) gezeigt.push(PLATZHALTER);
  else if (rest.length > 0) gezeigt.push("…");
  return `/${gezeigt.join("/")}`;
}

function routenMuster(req: { route?: { path?: unknown }; originalUrl?: unknown }, bekannte: Set<string>) {
  const pfad = req.route?.path;
  if (typeof pfad === "string") return pfad;
  const muster = pfadMuster(req.originalUrl);
  if (muster === UNBEKANNT || bekannte.has(muster)) return muster;
  if (bekannte.size >= MAX_MUSTER_OHNE_ROUTE) return ANDERE;
  bekannte.add(muster);
  return muster;
}

export function anfrageMessung(telemetrie: Telemetrie): (req: Request, res: Response, next: NextFunction) => void {
  const bekannte = new Set<string>();
  return function anfrageMessungMiddleware(req: Request, res: Response, next: NextFunction) {
    if (!telemetrie.aktiv) {
      next();
      return;
    }
    const beginn = process.hrtime.bigint();
    res.once("close", () => {
      const dauerMs = Number(process.hrtime.bigint() - beginn) / NANOSEKUNDEN_JE_MS;
      telemetrie.messeAnfrage({ route: routenMuster(req, bekannte), method: req.method, status: res.statusCode, dauerMs });
    });
    next();
  };
}
