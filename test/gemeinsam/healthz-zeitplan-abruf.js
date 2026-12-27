import express from "express";

import { registerPublicRoutes } from "../../src/app.js";
import { mitRoutenServer } from "../anrufe/routen-server.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const COMMIT = "b8c0ffee";
const OHNE_POOL = { poolZustand: () => null };

export const GESUND = { ok: true, commit: COMMIT };

export function mitHealthz(ueberfaellige, ablauf) {
  const router = express.Router();
  registerPublicRoutes({
    app: router,
    config: { server: { deployedCommit: COMMIT, webDistDir: "kein-web" } },
    store: OHNE_POOL,
    healthzOptionen: { zeitplaene: ueberfaellige },
  });
  return mitRoutenServer(router, (basis) =>
    ablauf(async () => {
      const antwort = await abrufMitFrist(`${basis}/healthz`);
      return { status: antwort.status, koerper: await antwort.json() };
    }),
  );
}

export function healthz(queue) {
  return mitHealthz(queue.ueberfaellige, (abruf) => abruf());
}
