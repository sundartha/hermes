import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import { postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  OIDC_KAUF_ECHT_GEHEIMNIS,
  STRIPE_REGISTER_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_KAUF_ECHT_SCHLUESSEL,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { kaufAufbau } from "../gemeinsam/kauf-zwei-instanzen-aufbau.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const STRIPE_PFAD = "/webhooks/stripe";
const BESTELL_PFAD = "/v2/number_orders";
const GESCHEITERTE_NUMMERN = ["+12025550111", "+12025550112", "+12025550113"];
const ABGESCHLOSSEN = ["active", "failed", "released"];
const NUMMERN_SQL = "SELECT id, status FROM number WHERE tenant_id = $1 ORDER BY id";
const KENNZEICHNUNG_SQL = "SELECT id, kauf_aufgegeben_at IS NOT NULL AS aufgegeben FROM number WHERE tenant_id = $1 ORDER BY id";
const ZUSTAND_SQL = "SELECT abo_zustand FROM tenant WHERE id = $1";
const SPUR = /stripe_webhook_activate [^\n]*provision=([\w:]+)/g;
const AUFGEGEBEN_GRUND = "nummernkauf_aufgegeben";
const UMGEBUNG = {
  PAYMENT_ENABLED: "true",
  PROVISIONING_ENABLED: "true",
  PROVISIONING_COUNTRY: "US",
  GEO_ENABLED: "false",
  MAX_NUMBERS: "10",
  MAX_NUMBERS_PER_TENANT: "1",
  STRIPE_SECRET_KEY: STRIPE_REGISTER_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_API_KEY: TELNYX_KAUF_ECHT_SCHLUESSEL,
  TELNYX_CONNECTION_ID: "conn_aufgegeben",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  OIDC_CLIENT_ID: "aufgegeben-client",
  OIDC_CLIENT_SECRET: OIDC_KAUF_ECHT_GEHEIMNIS,
  ...PLAN_PRICE_BOOT_ENV,
};

function fallFuer(mandant) {
  return {
    mandant,
    sub: `sub-${mandant}`,
    kunde: `cus_${mandant}`,
    haengend: `num_haengt_${mandant}`,
    abo: { id: `sub_abo_${mandant}`, status: "active" },
  };
}

function stripeAttrappe(fall) {
  const aboVon = () => ({
    id: fall.abo.id,
    object: "subscription",
    customer: fall.kunde,
    status: fall.abo.status,
    cancel_at_period_end: false,
    default_payment_method: { id: `pm_${fall.mandant}`, type: "card" },
    items: { object: "list", data: [{ id: `si_${fall.abo.id}`, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID } }] },
  });
  return function stripeAntwort({ req, res, vermerke }) {
    vermerke({ methode: req.method, pfad: req.url });
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (req.url.startsWith("/v1/payment_methods/"))
      return res.end(JSON.stringify({ id: `pm_${fall.mandant}`, object: "payment_method", type: "card" }));
    if (req.url.startsWith("/v1/subscriptions?")) return res.end(JSON.stringify({ object: "list", data: [aboVon()], has_more: false }));
    if (req.url.startsWith("/v1/subscriptions/")) return res.end(JSON.stringify({ ...aboVon(), latest_invoice: { total: 0 } }));
    res.end("{}");
  };
}

let meldungsNummer = 0;

async function aboMelden(prozess, fall, art = "customer.subscription.created") {
  meldungsNummer += 1;
  const antwort = await abrufMitFrist(`${prozess.localUrl}/healthz`);
  const zeit = Math.floor(Date.parse(antwort.headers.get("date")) / MS_JE_SEKUNDE);
  const koerper = JSON.stringify({
    id: `evt_${fall.mandant}_${meldungsNummer}`,
    type: art,
    created: zeit,
    data: {
      object: { id: fall.abo.id, status: fall.abo.status, cancel_at_period_end: false, customer: fall.kunde, metadata: { tenant_ref: fall.mandant } },
    },
  });
  const mac = createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${koerper}`).digest("hex");
  return abrufMitFrist(`${prozess.localUrl}${STRIPE_PFAD}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": `t=${zeit},v1=${mac}` },
    body: koerper,
  });
}

const bestellungen = (telnyx) =>
  telnyx.requests.filter((anfrage) => anfrage.method === "POST" && anfrage.path === BESTELL_PFAD).map((anfrage) => JSON.parse(anfrage.body));

const spuren = (prozess) => [...prozess.stdout.matchAll(SPUR)].map((treffer) => treffer[1]);

function aufbauMitDreiGescheitertenBestellungen(t, fall) {
  return kaufAufbau(t, {
    umgebung: UMGEBUNG,
    stripeAntwort: stripeAttrappe(fall),
    mandant: fall.mandant,
    sub: fall.sub,
    telnyxBestellungen: GESCHEITERTE_NUMMERN.map((e164) => ({ referenz: `hermes-${fall.haengend}`, status: "failure", e164 })),
    seede: async (ausfuehren) => {
      await ausfuehren(
        `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, country, stripe_customer_id,
           stripe_payment_method_id, stripe_payment_method_type)
         VALUES ($1, 'suspended', 'Kunde Aufgegeben', 'Kunde', 'card', 'US', $2, $3, 'card')`,
        [fall.mandant, fall.kunde, `pm_${fall.mandant}`],
      );
      await ausfuehren("INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)", [fall.sub, `${fall.sub}@test.invalid`, fall.mandant]);
      await ausfuehren("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'provisioning', 'US')", [
        fall.haengend,
        fall.mandant,
      ]);
      await ausfuehren(
        `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error)
         VALUES ($1, $2, $3, 'provision_number', 'failed', $4, 1, 'Antwort verloren')`,
        [`job_${fall.haengend}`, fall.mandant, fall.haengend, `provision_${fall.haengend}`],
      );
    },
  });
}

async function kaufAufgegeben(t, { fall, sql, aenderungen, a, diagnose, telnyx }) {
  assert.equal((await aboMelden(a, fall)).status, HTTP_OK);
  await diagnose(() =>
    warteBis(t, { quellen: [aenderungen, a.ereignisse] }, async () =>
      (await sql(NUMMERN_SQL, [fall.mandant])).every((nummer) => ABGESCHLOSSEN.includes(nummer.status)),
    ),
  );
  assert.deepEqual(
    await sql(NUMMERN_SQL, [fall.mandant]),
    [{ id: fall.haengend, status: "failed" }],
    "nach drei gescheiterten Bestellungen der Kundenreferenz ist die Nummer failed",
  );
  assert.deepEqual(bestellungen(telnyx), [], "nach drei gescheiterten Bestellungen bestellt Hermes kein viertes Mal");
  assert.deepEqual(
    await sql(KENNZEICHNUNG_SQL, [fall.mandant]),
    [{ id: fall.haengend, aufgegeben: true }],
    "der Nummernsatz trägt die Kennzeichnung Kauf aufgegeben",
  );
  assert.ok(
    a.stdout.includes(`[nummernkauf-aufgegeben] number=${fall.haengend}`),
    "das Aufgeben steht mit der Nummer im Protokoll",
  );
}

test(
  "Kauf aufgegeben: eine weitere Stripe-Meldung aktiv kauft nicht, der Halt nennt nummernkauf_aufgegeben und setzt den gekennzeichneten Nummernsatz voraus",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    const fall = fallFuer("t_aufgegeben_halt");
    const aufbau = await aufbauMitDreiGescheitertenBestellungen(t, fall);
    const { telnyx, sql, aenderungen, a, diagnose } = aufbau;
    await kaufAufgegeben(t, { fall, ...aufbau });

    const spurenVorher = spuren(a).length;
    assert.equal((await aboMelden(a, fall)).status, HTTP_OK);
    await diagnose(() => warteBis(t, { quellen: [aenderungen, a.ereignisse] }, () => spuren(a).length > spurenVorher));

    assert.equal(
      spuren(a).at(-1),
      `withheld:${AUFGEGEBEN_GRUND}`,
      "der Anstoß hält mit Grund nummernkauf_aufgegeben an, weil der Mandant einen gekennzeichneten Nummernsatz hat",
    );
    assert.deepEqual(bestellungen(telnyx), [], "der weitere Anstoß bestellt nichts bei Telnyx");
    assert.deepEqual(
      await sql(KENNZEICHNUNG_SQL, [fall.mandant]),
      [{ id: fall.haengend, aufgegeben: true }],
      "der weitere Anstoß legt keinen neuen Nummernsatz an",
    );
  },
);

test(
  "Rückkehrer nach Beendet, dessen letzter Kauf aufgegeben war: das neue Abo bringt eine neue aktive Nummer mit neuer Kundenreferenz",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    const fall = fallFuer("t_aufgegeben_rueckkehr");
    const aufbau = await aufbauMitDreiGescheitertenBestellungen(t, fall);
    const { telnyx, sql, aenderungen, a, diagnose } = aufbau;
    await kaufAufgegeben(t, { fall, ...aufbau });

    fall.abo.status = "canceled";
    assert.equal((await aboMelden(a, fall, "customer.subscription.deleted")).status, HTTP_OK);
    await diagnose(() =>
      warteBis(t, { quellen: [aenderungen, a.ereignisse] }, async () => (await sql(ZUSTAND_SQL, [fall.mandant]))[0]?.abo_zustand === "beendet"),
    );

    fall.abo = { id: `sub_neu_${fall.mandant}`, status: "active" };
    assert.equal((await aboMelden(a, fall)).status, HTTP_OK);
    await diagnose(() =>
      warteBis(t, { quellen: [aenderungen, a.ereignisse] }, async () => {
        const neue = (await sql(NUMMERN_SQL, [fall.mandant])).filter((nummer) => nummer.id !== fall.haengend);
        return neue.length > 0 && neue.every((nummer) => ABGESCHLOSSEN.includes(nummer.status));
      }),
    );

    const nummern = await sql(NUMMERN_SQL, [fall.mandant]);
    const neue = nummern.filter((nummer) => nummer.id !== fall.haengend);
    assert.deepEqual(
      neue.map(({ status }) => status),
      ["active"],
      "der frühere Nummernsatz Kauf aufgegeben blockiert den Kauf für das neue Abo nicht",
    );
    assert.deepEqual(
      bestellungen(telnyx).map((koerper) => koerper.customer_reference),
      [`hermes-${neue[0].id}`],
      "genau eine Bestellung, mit der Kundenreferenz der neuen Nummer",
    );
    assert.equal(
      nummern.find((nummer) => nummer.id === fall.haengend).status,
      "released",
      "beim Übergang nach Beendet geht der aufgegebene Nummernsatz nach released",
    );
  },
);
