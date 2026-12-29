import { isIP } from "node:net";

import type { NextFunction, Request, Response } from "express";

export function besucherAdresse(kopf: string | string[] | undefined): string | null {
  return typeof kopf === "string" && isIP(kopf) !== 0 ? kopf : null;
}

export function uebernehmeBesucherAdresse(req: Request, _res: Response, next: NextFunction): void {
  const adresse = besucherAdresse(req.headers["cf-connecting-ip"]);
  if (adresse !== null) Object.assign(req.headers, { "x-forwarded-for": adresse });
  next();
}
