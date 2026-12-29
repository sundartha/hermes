import { mitZeitanteilen, type Zeitanteile } from "./anfrage-zeitanteile.ts";
import { NANOSEKUNDEN_JE_MS } from "./betriebsmessung.ts";
import { HTTP_TOO_MANY_REQUESTS } from "./http.ts";
import { MS_PER_HOUR } from "./timer.ts";
import type { Telemetrie } from "./telemetrie.ts";
import type { NextFunction, Request, Response } from "express";
import { jetztMs, monotonNs } from "./zeitquelle.ts";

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

interface BekannteMuster {
  erreichteRouten: Set<string>;
  abgewiesen: Set<string>;
  uebrige: Set<string>;
}

function routenMuster(req: { route?: { path?: unknown }; originalUrl?: unknown }, status: number, bekannte: BekannteMuster) {
  const pfad = req.route?.path;
  if (typeof pfad === "string") {
    bekannte.erreichteRouten.add(pfadMuster(pfad));
    return { route: pfad, ohneMuster: false };
  }
  const muster = pfadMuster(req.originalUrl);
  const schonBekannt = Object.values(bekannte).some((menge: Set<string>) => menge.has(muster));
  if (muster === UNBEKANNT || schonBekannt) return { route: muster, ohneMuster: true };
  const ohneRoute = status === HTTP_TOO_MANY_REQUESTS ? bekannte.abgewiesen : bekannte.uebrige;
  if (ohneRoute.size >= MAX_MUSTER_OHNE_ROUTE) return { route: ANDERE, ohneMuster: true };
  ohneRoute.add(muster);
  return { route: muster, ohneMuster: true };
}

interface Zeit {
  hrtime: () => bigint;
  jetzt: () => number;
}
interface Optionen {
  zeit?: Zeit;
  schreibe?: (zeile: string) => void;
}

export const ECHTE_ZEIT: Zeit = { hrtime: () => monotonNs(), jetzt: () => jetztMs() };

function schreibeInsLog(zeile: string) {
  console.log(zeile);
}

const ANTEIL_FELDER = ["anbieterMs", "datenbankMs"] as const;

function anteileGerundet(anteile: Zeitanteile) {
  const gerundet: Zeitanteile = {};
  for (const feld of ANTEIL_FELDER) {
    const wert = anteile[feld];
    if (wert !== undefined) gerundet[feld] = Math.round(wert);
  }
  return gerundet;
}

function langsamZeile(angaben: { route: string; method: string; status: number; dauerMs: number }, anteile: Zeitanteile) {
  return `[langsam] ${JSON.stringify({ ...angaben, dauerMs: Math.round(angaben.dauerMs), ...anteileGerundet(anteile) })}`;
}

export function anfrageMessung(telemetrie: Telemetrie, optionen: Optionen = {}): (req: Request, res: Response, next: NextFunction) => void {
  const { zeit = ECHTE_ZEIT, schreibe = schreibeInsLog } = optionen;
  const bekannte: BekannteMuster = { erreichteRouten: new Set(), abgewiesen: new Set(), uebrige: new Set() };
  let stunde: { nummer: number; anzahl: number } | undefined;
  return function anfrageMessungMiddleware(req: Request, res: Response, next: NextFunction) {
    const beginn = zeit.hrtime();
    const anteile: Zeitanteile = {};
    res.once("close", () => {
      const dauerMs = Number(zeit.hrtime() - beginn) / NANOSEKUNDEN_JE_MS;
      const { route, ohneMuster } = routenMuster(req, res.statusCode, bekannte);
      if (telemetrie.aktiv) {
        const messwert = { route, method: req.method, status: res.statusCode, dauerMs };
        telemetrie.messeAnfrage(messwert);
        if (ohneMuster) telemetrie.messeAnfrageOhneRoute(messwert);
      }
      if (dauerMs <= LANGSAM_AB_MS) return;
      const nummer = Math.floor(zeit.jetzt() / MS_PER_HOUR);
      if (stunde?.nummer !== nummer) stunde = { nummer, anzahl: 0 };
      if (stunde.anzahl >= MAX_LANGSAM_JE_STUNDE) return;
      stunde.anzahl += 1;
      schreibe(langsamZeile({ route, method: req.method, status: res.statusCode, dauerMs }, anteile));
    });
    mitZeitanteilen(anteile, next);
  };
}
