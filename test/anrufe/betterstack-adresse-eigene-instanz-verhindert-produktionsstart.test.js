import assert from "node:assert/strict";
import { test } from "node:test";
import { starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";

const GEHEIMER_PFAD = "geheimer-eingang-q7x9";
const PROD_SAFE = {
  RENDER_EXTERNAL_URL: "https://agent.onrender.com",
  DASHBOARD_PASSWORD: "prod-geheim",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
};

test("Zeigt die Alarmadresse auf einen fremden Dienst, startet die Produktion nicht, nennt den Grund und verrät den Pfad der Adresse nicht", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
    env: { ...PROD_SAFE, BETTERSTACK_ALERT_URL: `https://evilbetterstack.com/${GEHEIMER_PFAD}` },
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /BETTERSTACK_ALERT_URL ist leer/);
  assert.match(output, /BETTERSTACK_ALERT_URL zeigt nicht auf Better Stack/);
  assert.equal(output.includes(GEHEIMER_PFAD), false);
  assert.doesNotMatch(output, /Gateway laeuft/);
});
