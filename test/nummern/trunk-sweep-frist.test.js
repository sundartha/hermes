import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { KONTO_SCHLUESSEL, LISTE_ABFRAGEN, starteNummernkonto } from "../gemeinsam/el-nummernkonto.js";
import { TELNYX_TEST_TENANT_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const FRIST_MS = 120_000;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_TOO_MANY = 429;
const HTTP_UNAVAILABLE = 503;
const BELEGT_AM = "2026-12-01T08:00:00.123Z";
const FINGERABDRUCK = "fp_vor_dem_start";
const SOFORT_ABGELAUFEN = `const echt = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = (ms) => ms === ${FRIST_MS} ? AbortSignal.abort(new DOMException("frist", "TimeoutError")) : echt(ms);`;
const FRIST_LAEUFT_AB = { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(SOFORT_ABGELAUFEN)}` };

const antwortet = (status) => (res) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ detail: "Text des Anbieters" }));

async function starteMitGestoerterListe(t, { beantworteListe, env = {} }) {
  const { anfragen, umgebung } = await starteNummernkonto(t, { beantworteListe });
  const seed = seedState({
    numbers: [
      {
        id: "num_frist",
        tenantId: BOOTSTRAP_TENANT_ID,
        e164: TELNYX_TEST_TENANT_NUMBER,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: "phnum_frist",
        elInboundTrunkBelegtAt: BELEGT_AM,
        elInboundTrunkZugangFp: FINGERABDRUCK,
      },
    ],
  });
  const srv = await starteHermesAufPglite({ env: { ...umgebung, PROVISIONING_ENABLED: "true", ...env }, seed });
  t.after(() => srv.stop());
  await srv.warteBis(t, () => /\[el-trunk\] sweep .*\n/.test(srv.stdout));
  return { srv, anfragen: [...anfragen], nummer: (await srv.leseSpeicher()).numbers[0] };
}

for (const { fall, status, stoerung, erreichtAnbieter = true } of [
  { fall: "antwortet ElevenLabs auf die Nummernliste mit 429", status: "429", stoerung: { beantworteListe: antwortet(HTTP_TOO_MANY) } },
  { fall: "antwortet ElevenLabs auf die Nummernliste mit 503", status: "503", stoerung: { beantworteListe: antwortet(HTTP_UNAVAILABLE) } },
  { fall: "bricht die Verbindung beim Holen der Nummernliste ab", status: "fehler", stoerung: { beantworteListe: (_res, req) => req.socket.destroy() } },
  { fall: "kommt statt der Nummernliste etwas anderes zurück", status: "fehler", stoerung: { beantworteListe: antwortet(HTTP_OK) } },
  { fall: "läuft das Holen der Nummernliste in die Frist", status: "timeout", stoerung: { env: FRIST_LAEUFT_AB }, erreichtAnbieter: false },
]) {
  test(`Beim Start ${fall}: Hermes ändert nichts an den Nummern, nennt status=${status} und läuft weiter`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { srv, anfragen, nummer } = await starteMitGestoerterListe(t, stoerung);

    const zeilen = srv.stdout.split("\n").filter((zeile) => zeile.startsWith("[el-trunk]"));
    assert.deepEqual(zeilen, [`[el-trunk] sweep uebersprungen grund=nummernliste status=${status}`]);
    if (erreichtAnbieter) assert.deepEqual(anfragen, [LISTE_ABFRAGEN], "nach der gescheiterten Liste folgt keine weitere Anfrage");
    assert.equal(nummer.elInboundTrunkBelegtAt, BELEGT_AM);
    assert.equal(nummer.elInboundTrunkZugangFp, FINGERABDRUCK);
    assert.equal(srv.stdout.includes(KONTO_SCHLUESSEL), false, "kein Schlüssel im Protokoll");
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, HTTP_OK);
  });
}
