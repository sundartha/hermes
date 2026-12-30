import express from "express";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { bisDatenbankRuhig, makePgTestStore } from "../pg-helpers.js";

export const COOKIE_CONSENT_PFAD = "/api/cookie-consent";

export async function websiteDienst({ store, runner, zeitplan }) {
  const app = express();
  app.use(express.json());
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: webLoginBasisKonfiguration("https://api.workos.test"),
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan,
  });
  return { app, zeitplaeneAnmelden };
}

export async function mitCookieProtokoll(pruefe, { laeuferUmhuellen = (runner) => runner } = {}) {
  const { store, db, runner } = await makePgTestStore();
  const { app } = await websiteDienst({ store, runner: laeuferUmhuellen(runner) });
  const server = await new Promise((fertig) => {
    const lauschend = app.listen(0, "127.0.0.1", () => fertig(lauschend));
  });
  const basis = `http://127.0.0.1:${server.address().port}`;
  const sende = ({ body, origin, contentType = "text/plain;charset=UTF-8", pfad = COOKIE_CONSENT_PFAD }) =>
    abrufMitFrist(`${basis}${pfad}`, {
      method: "POST",
      headers: { "content-type": contentType, ...(typeof origin === "string" ? { origin } : {}) },
      body,
    });
  const zeilen = async () => {
    const { rows } = await db.query(
      `SELECT consent_id, version, statistics, marketing, site FROM cookie_consent_log ORDER BY id`,
    );
    return rows;
  };
  try {
    await bisDatenbankRuhig(runner);
    return await pruefe({ db, sende, zeilen });
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}
