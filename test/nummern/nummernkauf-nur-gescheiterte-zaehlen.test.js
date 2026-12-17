import { test } from "node:test";
import assert from "node:assert/strict";

import { mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { withFetch } from "../helpers.js";
import { BESTELLSTATUS, kundenreferenz, telnyxMitBestellungen } from "../helpers/telnyx-bestellungen.js";

process.env.TELNYX_API_BASE = "https://telnyx.test";
process.env.TELNYX_API_KEY = "KEYtest-nur-gescheiterte";

const { numberProvisioning } = await import("../../src/telephony/registry.ts");
const { handleProvisionJob } = await import("../../src/worker/provisioning.ts");
const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");
const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { speicher } = await oeffneFassadeAufPglite();
const { NUMBER_STATUS } = speicher;

const AUFGEGEBEN_ZAEHLER = "hermes.number_order.given_up";
const EXPORT_INTERVALL_MS = 60_000;
const KANDIDATEN = ["+12025550100", "+12025550101", "+12025550102", "+12025550103"];
const UNBEKANNTER_STATUS = "cancelled";
const ARGS = { countryCode: "US", connectionId: "conn_1" };
const TENANT = "t_nur_gescheiterte";
const STILL = { log: () => {}, warn: () => {} };

function angefragteNummer(numberId) {
  const state = speicher.load();
  if (!state.tenants.some((tenant) => tenant.id === TENANT)) state.tenants.push({ id: TENANT, status: "active" });
  state.numbers.push({
    id: numberId,
    e164: null,
    tenantId: TENANT,
    provider: "telnyx",
    country: "US",
    language: "en",
    status: NUMBER_STATUS.PROVISIONING,
    providerNumberId: null,
  });
  return state;
}

const nummerVon = (state, numberId) => state.numbers.find((nummer) => nummer.id === numberId);

const zweiGescheitert = (numberId) =>
  [KANDIDATEN[0], KANDIDATEN[1]].map((e164) => ({ referenz: kundenreferenz(numberId), status: BESTELLSTATUS.GESCHEITERT, e164 }));

async function kaufLauf(telnyx, state, numberId) {
  await mitKurzerFrist(() =>
    withFetch(telnyx.fetchImpl, async () => {
      await handleProvisionJob(
        state,
        { payload: { numberId } },
        { provisioner: numberProvisioning(), logger: STILL, opts: ARGS },
      ).catch(() => {});
    }),
  );
}

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
const zahl = (punkt) => Number(punkt.asInt ?? punkt.asDouble);

async function aufgegebenGezaehlt({ telemetrie, empfaenger }) {
  await telemetrie.spuele();
  const letzter = empfaenger.exporte.at(-1) ?? { resourceMetrics: [] };
  return metrikenVon(letzter)
    .filter((metrik) => metrik.name === AUFGEGEBEN_ZAEHLER && metrik.sum)
    .flatMap((metrik) => metrik.sum.dataPoints)
    .reduce((summe, punkt) => summe + zahl(punkt), 0);
}

async function mitMessung(lauf) {
  const empfaenger = await startEmpfaenger();
  try {
    const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: OTLP_MESSWERTE_TOKEN, intervallMs: EXPORT_INTERVALL_MS });
    try {
      return await lauf({ telemetrie, empfaenger });
    } finally {
      await telemetrie.stoppe();
    }
  } finally {
    await empfaenger.stop();
  }
}

for (const [fall, dritte] of [
  ["eine success-Bestellung ohne Nummer", { status: BESTELLSTATUS.ERFOLG }],
  [`eine Bestellung mit unbekanntem Status ${UNBEKANNTER_STATUS}`, { status: UNBEKANNTER_STATUS, e164: KANDIDATEN[3] }],
]) {
  test(`Zwei gescheiterte Bestellungen und ${fall}: Hermes gibt nicht auf, bestellt genau einmal neu und aktiviert die Nummer, Zähler unverändert`, async () => {
    await mitMessung(async (messung) => {
      const numberId = `num_nur_gescheiterte_${dritte.status}`;
      const state = angefragteNummer(numberId);
      const telnyx = telnyxMitBestellungen({
        e164: KANDIDATEN[2],
        kandidaten: KANDIDATEN,
        vorhandene: [...zweiGescheitert(numberId), { referenz: kundenreferenz(numberId), ...dritte }],
      });
      const vorher = await aufgegebenGezaehlt(messung);

      await kaufLauf(telnyx, state, numberId);

      assert.equal(
        telnyx.bestellungen.length,
        1,
        "nur gescheiterte Bestellungen zählen zu den drei bis zum Aufgeben: Hermes bestellt nach zwei gescheiterten genau einmal neu",
      );
      const [{ koerper }] = telnyx.bestellungen;
      assert.equal(koerper.customer_reference, kundenreferenz(numberId));
      const [{ phone_number: gekauft }] = koerper.phone_numbers;
      const nummer = nummerVon(state, numberId);
      assert.equal(nummer.status, NUMBER_STATUS.ACTIVE);
      assert.equal(nummer.e164, gekauft);
      assert.ok(!nummer.kaufAufgegebenAt, "eine nicht gescheiterte Bestellung lässt Hermes den Kauf nicht aufgeben");
      assert.equal(await aufgegebenGezaehlt(messung), vorher, `${AUFGEGEBEN_ZAEHLER} steigt nicht`);
    });
  });
}
