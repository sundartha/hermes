import type { RequestHandler } from "express";
import { isTrustedLocalCaller, HTTP_SERVICE_UNAVAILABLE } from "./utils/eingang.ts";

interface Abschaltweiche {
  einschalten: () => void;
  laeuft: () => boolean;
  middleware: RequestHandler;
}

const RETRY_AFTER_SEKUNDEN = "5";

export const OFFENE_WEICHE: RequestHandler = (_req, _res, next) => {
  next();
};

export function makeAbschaltweiche(): Abschaltweiche {
  let eingeschaltet = false;
  return {
    einschalten: () => {
      eingeschaltet = true;
    },
    laeuft: () => eingeschaltet,
    middleware: (req, res, next) => {
      if (!eingeschaltet || isTrustedLocalCaller(req)) {
        next();
        return;
      }
      res
        .status(HTTP_SERVICE_UNAVAILABLE)
        .set({ "Retry-After": RETRY_AFTER_SEKUNDEN, Connection: "close" })
        .end();
    },
  };
}
