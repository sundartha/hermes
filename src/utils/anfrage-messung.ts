import { NANOSEKUNDEN_JE_MS } from "./betriebsmessung.ts";
import { MS_PER_HOUR } from "./timer.ts";
import type { Telemetrie } from "./telemetrie.ts";
import type { NextFunction, Request, Response } from "express";

const UNBEKANNT = "unbekannt";

const ANDERE = "andere";
const MAX_MUSTER_OHNE_ROUTE = 50;
const MAX_SEGMENTE = 3;
const LANGSAM_AB_MS = 250;
const MAX_LANGSAM_JE_STUNDE = 20;
const PLATZHALTER = ":id";
const NAME_SEGMENT = /^[A-Za-z_.-]{1,40}$/;
const TOKEN_STRECKE = /[A-Za-z0-9_-]{16,}/;

function segmentMuster(segment: string) {
  if (!NAME_SEGMENT.test(segment) || TOKEN_STRECKE.test(segment)) return PLATZHALTER;
  return segment;
}

function pfadMuster(url: unknown) {
  if (typeof url !== "string") return UNBEKANNT;
  const pfad = url.replace(/[?#].*/s, "");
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

interface Zeit {
  hrtime: () => bigint;
  jetzt: () => number;
}
interface Optionen {
  zeit?: Zeit;
  schreibe?: (zeile: string) => void;
}

export const ECHTE_ZEIT: Zeit = { hrtime: () => process.hrtime.bigint(), jetzt: () => Date.now() };

function schreibeInsLog(zeile: string) {
  console.log(zeile);
}

function langsamZeile(angaben: { route: string; method: string; status: number; dauerMs: number }) {
  return `[langsam] ${JSON.stringify({ ...angaben, dauerMs: Math.round(angaben.dauerMs) })}`;
}

export function anfrageMessung(telemetrie: Telemetrie, optionen: Optionen = {}): (req: Request, res: Response, next: NextFunction) => void {
  const { zeit = ECHTE_ZEIT, schreibe = schreibeInsLog } = optionen;
  const bekannte = new Set<string>();
  let stunde: { nummer: number; anzahl: number } | undefined;
  return function anfrageMessungMiddleware(req: Request, res: Response, next: NextFunction) {
    const beginn = zeit.hrtime();
    res.once("close", () => {
      const dauerMs = Number(zeit.hrtime() - beginn) / NANOSEKUNDEN_JE_MS;
      const route = routenMuster(req, bekannte);
      if (telemetrie.aktiv) telemetrie.messeAnfrage({ route, method: req.method, status: res.statusCode, dauerMs });
      if (dauerMs <= LANGSAM_AB_MS) return;
      const nummer = Math.floor(zeit.jetzt() / MS_PER_HOUR);
      if (stunde?.nummer !== nummer) stunde = { nummer, anzahl: 0 };
      if (stunde.anzahl >= MAX_LANGSAM_JE_STUNDE) return;
      stunde.anzahl += 1;
      schreibe(langsamZeile({ route, method: req.method, status: res.statusCode, dauerMs }));
    });
    next();
  };
}
