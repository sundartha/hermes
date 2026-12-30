import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { abrufMitFrist, mitAntwortfrist } from "./antwortfrist.mjs";
import { warteAuf } from "./instanz-ausgabe.js";

const ZEITGRENZE_MS = 120_000;
const TEILFRIST_MS = 10000;

function abbrechbareAnfrage(srv) {
  const anfrage = mitAntwortfrist(
    http.request(`${srv.localUrl}/voice/turn?callId=call_haengend`, {
      method: "POST",
      agent: false,
      headers: { "content-type": "application/x-www-form-urlencoded", "content-length": "18" },
    }),
  );
  const ausgang = new Promise((fertig) => {
    anfrage.on("response", () => fertig("beantwortet"));
    anfrage.on("error", () => fertig("abgebrochen"));
  });
  anfrage.write("Speec");
  return { ausgang, abbrechen: () => anfrage.destroy() };
}

test("B3: eine vom Client abgebrochene Anfrage haelt den Stopp nicht bis zur Teilfrist auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: { SHUTDOWN_DRAIN_TIMEOUT_MS: String(TEILFRIST_MS) } });
  t.after(() => {
    if (srv.child.exitCode === null) srv.child.kill("SIGKILL");
  });

  const anfrage = abbrechbareAnfrage(srv);
  await abrufMitFrist(`${srv.localUrl}/healthz`);
  anfrage.abbrechen();
  assert.equal(await anfrage.ausgang, "abgebrochen");

  const prozessEnde = warteAuf(() => "Ende des Hermes-Prozesses nach SIGTERM", async () => (await once(srv.child, "close"))[0]);
  srv.child.kill("SIGTERM");
  await warteBis(t, { quellen: [srv.ereignisse] }, () => /\[shutdown\] Signal SIGTERM/.test(srv.stdout));
  const exitCode = await prozessEnde;

  assert.equal(exitCode, 0);
  assert.ok(!srv.stdout.includes("[shutdown] Teilfrist abgelaufen"), srv.stdout);
});
