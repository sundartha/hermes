import assert from "node:assert/strict";
import { test } from "node:test";
import { starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";

const GEHEIMER_PFAD = "geheimer-eingang-q7x9";
const PROD_SAFE = {
  RENDER_EXTERNAL_URL: "https://agent.onrender.com",
  MINUTEN_BESTAND_STARTER: "30",
  DASHBOARD_PASSWORD: "prod-geheim",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
};

const VERWORFEN = [
  `https://vodafone-agent.onrender.com/healthz?${GEHEIMER_PFAD}`,
  `https://evilbetterstack.com/${GEHEIMER_PFAD}`,
  `http://in.logs.betterstack.com/${GEHEIMER_PFAD}`,
];

for (const adresse of VERWORFEN) {
  test(`Produktion startet nicht mit verworfener Better-Stack-Adresse: ${adresse.replace(GEHEIMER_PFAD, "…")}`, async () => {
    const { code, output } = await starteHermesAufPgliteBisAbbruch({
      env: { ...PROD_SAFE, BETTERSTACK_ALERT_URL: adresse },
    });
    assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
    assert.match(output, /\[boot\] Start abgebrochen/);
    assert.match(output, /BETTERSTACK_ALERT_URL ist leer/);
    assert.match(output, /BETTERSTACK_ALERT_URL zeigt nicht auf Better Stack/);
    assert.equal(output.includes(GEHEIMER_PFAD), false);
    assert.doesNotMatch(output, /Gateway laeuft/);
  });
}
