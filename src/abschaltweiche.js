import { isTrustedLocalCaller, HTTP_SERVICE_UNAVAILABLE } from "./utils/eingang.ts";

const RETRY_AFTER_SEKUNDEN = "5";

export const OFFENE_WEICHE = (_req, _res, next) => {
  next();
};

export function makeAbschaltweiche() {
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
