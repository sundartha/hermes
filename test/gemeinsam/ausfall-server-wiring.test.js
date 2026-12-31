import { test } from "node:test";
import { EventEmitter } from "node:events";
import http from "node:http";
import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";
import { seedState, PLAN_PRICE_BOOT_ENV, EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { starteHermesAufTestdatenbankMitAusfallVorab } from "./hilfe-7235-ausfall-vorab.js";

const SWEEP_TAKT_MS = 61_000;
const KURZER_TAKT_MS = 50;
const ZEITGRENZE_MS = 120_000;
const TAG_MS = 86_400_000;
const AUSFALL_SEIT_MS = 60_000;
const EINRICHTUNGSGEBUEHR_CENT = "500";
const PREISSONDE_OHNE_SPERRFRIST_MS = "1";
const ZIEL = "+4915112345678";
const AUSFALL_EIMER = "not-placed:invite-403";
const ABWEICHENDER_PREIS = { unit_amount: 1, currency: "eur" };
const TARIFPREISE = Object.values(PLAN_PRICE_BOOT_ENV);

const taktVerkuerzen = [
  "const takt = Number(process.env.COST_TRUING_SWEEP_INTERVAL_MS);",
  "const echt = globalThis.setInterval;",
  `globalThis.setInterval = (fn, ms, ...rest) => echt(fn, ms === takt ? ${KURZER_TAKT_MS} : ms, ...rest);`,
].join("\n");
const SCHNELLER_TAKT = {
  COST_TRUING_SWEEP_INTERVAL_MS: String(SWEEP_TAKT_MS),
  OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: String(TAG_MS),
  OUTAGE_ALERT_WINDOW_MS: String(TAG_MS),
  NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(taktVerkuerzen)}`,
};

async function mitAttrappe(antworten, ablauf) {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    anfragen.push(req.url);
    ereignisse.emit("aenderung");
    const treffer = antworten.find(([praefix]) => req.url.startsWith(praefix));
    res.writeHead(treffer ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(treffer ? treffer[1] : {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await ablauf({ url: `http://127.0.0.1:${server.address().port}`, anfragen, ereignisse });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function mitServer(optionen, ablauf) {
  const srv = await starteHermesAufTestdatenbankMitAusfallVorab({ seed: seedState(), ...optionen });
  try {
    return await ablauf(srv);
  } finally {
    await srv.stop();
  }
}

const abrufeJeTarifpreis = ({ anfragen }) => TARIFPREISE.map((preis) => anfragen.filter((anfrage) => anfrage.endsWith(`/prices/${preis}`)).length);

const mindestens = (anzahl, stripe) => abrufeJeTarifpreis(stripe).every((abrufe) => abrufe >= anzahl);

function standMitErholtemAusfall() {
  const stand = seedState();
  const vorhin = new Date(Date.now() - AUSFALL_SEIT_MS).toISOString();
  stand.outageAlerts = [
    { code: AUSFALL_EIMER, firstSeenAt: vorhin, lastSeenAt: vorhin, lastAttemptAt: vorhin, closedAt: null },
  ];
  stand.calls = [
    {
      id: "call_ok",
      tenantId: BOOTSTRAP_TENANT_ID,
      direction: "outbound",
      status: "completed",
      to: ZIEL,
      startedAt: vorhin,
      endedAt: vorhin,
      answeredAt: vorhin,
      failureReason: null,
    },
  ];
  return stand;
}

const stripeEnv = (stripeUrl) => ({
  ...EL_OUTBOUND_BOOT_ENV,
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test_x",
  STRIPE_API_BASE: stripeUrl,
  NUMBER_SETUP_FEE_CENTS: EINRICHTUNGSGEBUEHR_CENT,
  PRICE_DRIFT_MIN_INTERVAL_MS: PREISSONDE_OHNE_SPERRFRIST_MS,
  ...PLAN_PRICE_BOOT_ENV,
});

test(
  "E3B-01 / GP-P0 / GP-P6: im Sweep-Takt meldet der laufende Server einen erholten Ausfall, prüft den Alarmkanal und fragt die Tarifpreise nach dem Start erneut bei Stripe ab",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const eingang = await starteBetterStackAttrappe();
    t.after(eingang.close);
    const gemeldet = (id, status) => eingang.meldungen.some((meldung) => meldung.id === id && meldung.status === status);
    await mitAttrappe([["/v1/prices/", ABWEICHENDER_PREIS]], (stripe) =>
      mitServer(
        { seed: standMitErholtemAusfall(), env: { ...SCHNELLER_TAKT, ...stripeEnv(stripe.url), BETTERSTACK_ALERT_URL: eingang.url } },
        async (srv) => {
          const bis = (bedingung) => srv.warteBis(t, bedingung, [eingang.ereignisse, stripe.ereignisse]);
          await bis(() => gemeldet(AUSFALL_EIMER, "resolved"));
          await bis(() => gemeldet("self-test:alert-channel", "alert"));
          await bis(() => mindestens(2, stripe));
        },
      ),
    );
  },
);

test(
  "GP-P6: beim Start fragt Hermes jeden Tarifpreis bei Stripe ab",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitAttrappe([["/v1/prices/", ABWEICHENDER_PREIS]], (stripe) =>
      mitServer({ env: stripeEnv(stripe.url) }, (srv) => srv.warteBis(t, () => mindestens(1, stripe), [stripe.ereignisse])),
    ),
);
