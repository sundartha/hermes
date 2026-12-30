import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const WORKOS_BASIS = "https://workos.anmeldung-datenbank.invalid";

test("Hermes nur mit Datenbankadresse und SESSION_SECRET: GET /auth/login leitet auf den Anmeldedienst weiter", async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: { SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS, WORKOS_API_BASE: WORKOS_BASIS } });
  t.after(() => srv.stop());

  const anmeldung = await abrufMitFrist(`${srv.localUrl}/auth/login`, { redirect: "manual" });

  assert.ok(
    anmeldung.status >= 300 && anmeldung.status < 400,
    `GET /auth/login muss weiterleiten (3xx), war ${anmeldung.status}`,
  );
  assert.equal(
    new URL(anmeldung.headers.get("location")).origin,
    WORKOS_BASIS,
    "die Weiterleitung führt auf den Anmeldedienst",
  );
});
