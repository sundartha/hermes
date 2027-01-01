import type { Request, Response } from "express";
import { auditAuthFailed, safeEqual, HTTP_UNAUTHORIZED, antworteFehler } from "../../utils/eingang.ts";

const BEARER_PRAEFIX = "Bearer ";
const KEIN_ZWISCHENSPEICHER = "no-store";
const ABGELEHNT = "unauthorized";

interface Schluessel {
  erwartet: unknown;
  mindestLaenge: number;
  grund: string;
}

function bearerGueltig({ erwartet, mindestLaenge }: Schluessel, authorization: string | undefined): boolean {
  if (typeof erwartet !== "string" || erwartet.length < mindestLaenge) return false;
  return safeEqual(authorization, `${BEARER_PRAEFIX}${erwartet}`);
}

export function bearerAbgewiesen(schluessel: Schluessel, req: Request, res: Response): boolean {
  res.set("Cache-Control", KEIN_ZWISCHENSPEICHER);
  if (bearerGueltig(schluessel, req.headers.authorization)) return false;
  auditAuthFailed(req, schluessel.grund);
  antworteFehler(res, HTTP_UNAUTHORIZED, ABGELEHNT);
  return true;
}
