import { test, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, TELNYX_RESERVIERUNG_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { PREIS_JE_TARIF, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

const LAUF = "konto-loeschen";
const WORKOS_BASIS = "https://api.workos.test";
const WORKOS_VERWALTUNG = "wm-konto-loeschen";
const TELNYX_BASIS = "https://api.telnyx.test";
const NUTZER_PFAD = "/user_management/users/";
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_NICHT_DA = 404;
const HTTP_FEHLER = 500;
const STARTLAUF_HAETTE_GELOESCHT_MS = 1000;
const BETREIBER = "owner";
const AUDIT_AKTION = "konto_geloescht_nach_frist";

const START = "2025-06-01T00:00:00.000Z";
const STICHTAG = "2026-12-24T10:00:00.000Z";
const TAG_DAVOR = "2026-12-23T10:00:00.000Z";
const GESPERRT_SEIT = "2025-12-24T10:00:00.000Z";
const GESPERRT_EINEN_TAG_FRUEHER = "2025-12-23T10:00:00.000Z";
const GESPERRT_SEIT_13_MONATEN = "2025-11-24T10:00:00.000Z";

const MANDANTEN_TABELLEN = [
  "call",
  "transcript_segment",
  "action_item",
  "notification",
  "number",
  "provisioning_job",
  "account",
  "session",
  "settings",
  "usage",
  "usage_event",
  "call_cost_evidence",
  "anruf_frist",
  "leitungsplatz",
  "profile",
];

let config, wireWebLogin, makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser, withStripeStub, steuereTestUhr, jetztMs, starteTelemetrie;

before(async () => {
  [{ config }, { wireWebLogin }, { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser }, { steuereTestUhr, jetztMs }, { starteTelemetrie }] = await importNachUmgebung(
    { VOICE_TARIFF_DEFAULT_CENTS: "6" },
    () => import("../../src/config.ts"),
    () => import("../../src/wiring/web-login.js"),
    () => import("../pg-helpers.js"),
    () => import("../../src/utils/zeitquelle.ts"),
    () => import("../../src/utils/telemetrie.ts"),
  );
  const { makeStripeStub } = await import("../helpers.js");
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeStarterPriceId: PREIS_JE_TARIF.starter,
    stripeBusinessPriceId: PREIS_JE_TARIF.business,
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  Object.assign(config.auth, { sessionSecret: WEB_SITZUNGS_GEHEIMNIS, workosApiBase: WORKOS_BASIS, workosManagementApiKey: WORKOS_VERWALTUNG });
  Object.assign(config.telephony, { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: TELNYX_BASIS });
  withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);
});

function stelleUhr(zeitpunkt) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
}

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

const kundeVon = (tenant) => `cus_${tenant}`;
const aboVon = (tenant) => `sub_${tenant}`;
const beendet = (tenant) => [stripeAbo({ id: aboVon(tenant), status: "canceled" })];

function anbieterAttrappe() {
  const stand = { anfragen: [], stripe: new Map(), workos: new Map(), beimAboLesen: new Map(), nachErsterStripeAbfrage: new Map(), beimWorkosLoeschen: new Map() };
  stand.stripeFuer = (tenant, antwort) => stand.stripe.set(kundeVon(tenant), antwort);
  stand.stripeNormal = (tenant) => stand.stripe.delete(kundeVon(tenant));
  stand.workosAntwortet = (kennung, status) => stand.workos.set(kennung, status);
  stand.vergessen = () => {
    stand.anfragen.length = 0;
  };
  stand.workosLoeschungen = () =>
    stand.anfragen.filter((a) => a.origin === WORKOS_BASIS && a.methode === "DELETE").map((a) => decodeURIComponent(a.pfad.slice(NUTZER_PFAD.length)));
  stand.workosAnfragen = () => stand.anfragen.filter((a) => a.origin === WORKOS_BASIS);
  stand.stripeSchreibend = () => stand.anfragen.filter((a) => a.pfad.startsWith("/v1/") && a.methode !== "GET");

  const einmal = async (haken, schluessel) => {
    const arbeit = haken.get(schluessel);
    haken.delete(schluessel);
    if (arbeit) await arbeit();
  };
  const stripeAntwort = async (ziel, tenant) => {
    const antwort = stand.stripe.get(kundeVon(tenant)) ?? {};
    if (ziel.pathname === "/v1/subscriptions") {
      await einmal(stand.beimAboLesen, tenant);
      if (antwort.abosStatus) return Response.json({ error: { message: "kaputt" } }, { status: antwort.abosStatus });
      return Response.json({ object: "list", data: antwort.abos ?? beendet(tenant), has_more: false });
    }
    if (antwort.sitzungenStatus) return Response.json({ error: { message: "kaputt" } }, { status: antwort.sitzungenStatus });
    return Response.json({ object: "list", data: antwort.sitzungen ?? [], has_more: false });
  };
  const stripeLesen = async (ziel) => {
    const tenant = ziel.searchParams.get("customer")?.replace(/^cus_/, "") ?? "";
    const antwort = await stripeAntwort(ziel, tenant);
    await einmal(stand.nachErsterStripeAbfrage, tenant);
    return antwort;
  };
  const wege = [
    { passt: (z, m) => m === "GET" && (z.pathname === "/v1/subscriptions" || z.pathname === "/v1/checkout/sessions"), antwort: stripeLesen },
    { passt: (z, m) => m === "GET" && z.pathname === "/v1/events", antwort: () => Response.json({ object: "list", data: [], has_more: false }) },
    {
      passt: (z, m) => z.origin === WORKOS_BASIS && m === "DELETE",
      antwort: async (z, optionen) => {
        if (new Headers(optionen.headers).get("authorization") !== `Bearer ${WORKOS_VERWALTUNG}`) return new Response(null, { status: HTTP_NICHT_ANGEMELDET });
        const kennung = decodeURIComponent(z.pathname.slice(NUTZER_PFAD.length));
        await einmal(stand.beimWorkosLoeschen, kennung);
        return new Response(null, { status: stand.workos.get(kennung) ?? HTTP_OK });
      },
    },
  ];
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    stand.anfragen.push({ origin: ziel.origin, methode, pfad: ziel.pathname });
    const weg = wege.find((eintrag) => eintrag.passt(ziel, methode));
    return weg ? weg.antwort(ziel, optionen) : new Response("{}", { status: HTTP_NICHT_DA });
  };
  return stand;
}

const kontext = (db, tenant) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenant]);

const ZIFFERN = 6;
function ziffernVon(tenant) {
  const streuwert = crypto.createHash("sha256").update(tenant).digest("hex");
  return String(parseInt(streuwert.slice(0, 8), 16)).slice(-ZIFFERN).padStart(ZIFFERN, "0");
}

const persoenlich = (tenant) => ({
  vorname: `Vorname_${tenant}`,
  name: `Nachname_${tenant}`,
  privat: `+491517${ziffernVon(tenant)}`,
  nummer: (index) => `+49305${index}${ziffernVon(tenant)}`,
  mail: (sub) => `${sub}@konto-loeschen.invalid`,
});

const ANLAGE_VORGABE = Object.freeze({
  status: "suspended",
  aboZustand: "beendet",
  suspendedAt: GESPERRT_SEIT,
  nummern: ["released"],
  freigabeOffen: null,
  auftrag: null,
});

function anlageVon(tenant, angaben) {
  const subs = angaben.subs ?? [`sub_login_${tenant}`];
  return { ...ANLAGE_VORGABE, kunde: kundeVon(tenant), idpSubject: subs[0], ...angaben, subs };
}

async function mandantszeileAnlegen(db, tenant, a) {
  const p = persoenlich(tenant);
  await db.query(
    `INSERT INTO tenant (id, status, idp_subject, first_name, owner_name, private_number, stripe_customer_id, stripe_subscription_id, abo_zustand, suspended_at, number_release_pending, country)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'DE')
     ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, idp_subject = EXCLUDED.idp_subject, first_name = EXCLUDED.first_name,
       owner_name = EXCLUDED.owner_name, private_number = EXCLUDED.private_number, stripe_customer_id = EXCLUDED.stripe_customer_id,
       stripe_subscription_id = EXCLUDED.stripe_subscription_id, abo_zustand = EXCLUDED.abo_zustand, suspended_at = EXCLUDED.suspended_at,
       number_release_pending = EXCLUDED.number_release_pending`,
    [tenant, a.status, a.idpSubject, p.vorname, `${p.vorname} ${p.name}`, p.privat, a.kunde, a.kunde && aboVon(tenant), a.aboZustand, a.suspendedAt, a.freigabeOffen],
  );
}

async function anmeldungenAnlegen(db, tenant, subs) {
  const p = persoenlich(tenant);
  for (const sub of subs) {
    await db.query(`INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)`, [sub, p.mail(sub), tenant]);
    await db.query(`INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, '2099-01-01T00:00:00Z')`, [`sess_${sub}`, sub, tenant]);
  }
}

async function nummernAnlegen(db, tenant, { nummern, auftrag }) {
  const p = persoenlich(tenant);
  for (const [index, nummernStatus] of nummern.entries()) {
    await db.query(`INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ($1, $2, $3, 'telnyx', $4, $5)`, [
      `num_${tenant}_${index}`,
      tenant,
      p.nummer(index),
      nummernStatus,
      `pnum_${tenant}_${index}`,
    ]);
  }
  if (!auftrag) return;
  await db.query(
    `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key) VALUES ($1, $2, $3, 'provision_number', $4, $5)`,
    [`job_${tenant}`, tenant, `num_${tenant}_0`, auftrag, `provision_num_${tenant}_0`],
  );
}

async function anrufMitFolgenAnlegen(db, tenant) {
  const p = persoenlich(tenant);
  const anruf = `call_${tenant}`;
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, from_e164, to_e164)
     VALUES ($1, $2, $3, 'outbound', 'completed', '2025-11-01T09:00:00.000Z', $4, '+4930555999001')`,
    [anruf, tenant, `tok_${anruf}`, p.nummer(0)],
  );
  await db.query(`INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, 'caller', 'Hallo', '2025-11-01T09:00:01.000Z')`, [anruf, tenant]);
  await db.query(`INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at) VALUES ($1, $2, $3, 'Rückruf', 'task', false, '2025-11-01T09:05:00.000Z')`, [
    `ai_${tenant}`,
    tenant,
    anruf,
  ]);
  await db.query(`INSERT INTO notification (id, tenant_id, title, body, call_id, at) VALUES ($1, $2, 'Anruf', 'fertig', $3, '2025-11-01T09:05:00.000Z')`, [
    `note_${tenant}`,
    tenant,
    anruf,
  ]);
  await db.query(`INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at) VALUES ($1, $2, $3, 'voice_minute', 1, 6, '2025-11-01T09:05:00.000Z')`, [
    `ue_${tenant}`,
    tenant,
    anruf,
  ]);
  await db.query(`INSERT INTO call_cost_evidence (id, tenant_id, call_id, traeger, reife) VALUES ($1, $2, $3, 'telnyx', 'geschaetzt')`, [`cce_${tenant}`, tenant, anruf]);
  await db.query(`INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um) VALUES ($1, 'abfrage', $2, '2025-11-01T10:00:00Z') ON CONFLICT DO NOTHING`, [anruf, tenant]);
  await db.query(`INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um) VALUES ($1, 'telnyx', $2, '2025-11-01T10:00:00Z')`, [anruf, tenant]);
}

async function einstellungenAnlegen(db, tenant) {
  const p = persoenlich(tenant);
  await db.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
     VALUES ($1, 'Hermes', 'Hallo', false, false, true, false, false) ON CONFLICT (tenant_id) DO NOTHING`,
    [tenant],
  );
  await db.query(`INSERT INTO usage (tenant_id, calls) VALUES ($1, 1) ON CONFLICT (tenant_id) DO UPDATE SET calls = 1`, [tenant]);
  await db.query(`INSERT INTO profile (tenant_id, data) VALUES ($1, $2) ON CONFLICT (tenant_id) DO UPDATE SET data = EXCLUDED.data`, [
    tenant,
    JSON.stringify({ firstName: p.vorname, lastName: p.name }),
  ]);
}

async function mandantAnlegen(db, tenant, angaben = {}) {
  const anlage = anlageVon(tenant, angaben);
  await kontext(db, tenant);
  await mandantszeileAnlegen(db, tenant, anlage);
  await anmeldungenAnlegen(db, tenant, anlage.subs);
  await nummernAnlegen(db, tenant, anlage);
  await anrufMitFolgenAnlegen(db, tenant);
  await einstellungenAnlegen(db, tenant);
}

async function bestandVon(db, tenant) {
  await kontext(db, tenant);
  const bestand = {};
  const { rows } = await db.query(`SELECT to_jsonb(t) AS zeile FROM tenant t WHERE id = $1`, [tenant]);
  bestand.tenant = rows.map((r) => r.zeile);
  for (const tabelle of MANDANTEN_TABELLEN) {
    const { rows: zeilen } = await db.query(`SELECT to_jsonb(t) AS zeile FROM ${tabelle} t WHERE tenant_id = $1 ORDER BY to_jsonb(t)::text`, [tenant]);
    bestand[tabelle] = zeilen.map((r) => r.zeile);
  }
  await kontext(db, BETREIBER);
  return bestand;
}

async function auditZeilen(db, tenant) {
  const { rows } = await db.query(`SELECT actor_sub, tenant_id, action, detail FROM audit_log WHERE action = $1 AND tenant_id = $2`, [AUDIT_AKTION, tenant]);
  return rows;
}

function leer(bestand) {
  return Object.fromEntries(Object.keys(bestand).map((tabelle) => [tabelle, []]));
}

async function istGeloescht(db, tenant) {
  const bestand = await bestandVon(db, tenant);
  assert.deepEqual(bestand, leer(bestand), `${tenant}: nach dem Lauf steht in keiner Tabelle mit Mandantenbezug mehr eine Zeile`);
}

async function hermesStarten(db) {
  const runner = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }) };
  const store = makePgStoreMitSperre(runner);
  await store.init();
  const laeufe = new Map();
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app: express(),
    config,
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => laeufe.set(name, lauf) },
  });
  await zeitplaeneAnmelden();
  return {
    store,
    lauf: async (zeitpunkt) => {
      const konto = laeufe.get(LAUF);
      assert.equal(typeof konto, "function", `wireWebLogin meldet keinen Zeitplan ${LAUF} an`);
      stelleUhr(zeitpunkt);
      await kontext(db, BETREIBER);
      await konto();
    },
  };
}

function mitHermes(aufbau, ablauf) {
  const anbieter = anbieterAttrappe();
  return withStripeStub(anbieter.fetch, async () => {
    stelleUhr(START);
    const db = await pgliteAlsRolleOhneSuperuser();
    const hermes = await hermesStarten(db);
    await aufbau(db);
    await hermes.store.init();
    anbieter.vergessen();
    return ablauf({ db, anbieter, lauf: hermes.lauf, bestand: (tenant) => bestandVon(db, tenant), geloescht: (tenant) => istGeloescht(db, tenant) });
  });
}

async function bleibtUnveraendert(h, { tenant, vorher, subs }) {
  assert.deepEqual(await h.bestand(tenant), vorher, `${tenant}: jede Zeile bleibt Spalte für Spalte, wie sie war`);
  for (const sub of subs) assert.ok(!h.anbieter.workosLoeschungen().includes(sub), `${tenant}: kein DELETE an WorkOS für ${sub}`);
  assert.deepEqual(await auditZeilen(h.db, tenant), [], `${tenant}: kein Eintrag ${AUDIT_AKTION} im audit_log`);
}

const KUNDE = "t_frist_kunde";
const KUNDE_SUBS = ["sub_login_kunde_1", "sub_login_kunde_2"];
const KUNDE_IDP_FRUEHER = "idp_kunde_frueher";
const BLEIBT = "t_bleibt";
const KONTROLLE = "t_kontrolle";
const KONTROLLE_SUB = `sub_login_${KONTROLLE}`;

test("K1, K10: 12 Monate nach Abo-Ende löscht der tägliche Lauf Mandant, alle Daten, Profil und jede WorkOS-Anmeldung einmal; ein aktiver Mandant bleibt; im audit_log steht die Löschung ohne persönliche Daten", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, KUNDE, { subs: KUNDE_SUBS, idpSubject: KUNDE_IDP_FRUEHER, auftrag: "done" });
      await mandantAnlegen(db, BLEIBT, { status: "active", aboZustand: "aktiv", suspendedAt: null, nummern: ["active"] });
    },
    async (h) => {
      const vorher = await h.bestand(KUNDE);
      for (const [tabelle, zeilen] of Object.entries(vorher)) assert.ok(zeilen.length > 0, `Testaufbau: ${tabelle} hat eine Zeile für ${KUNDE}`);
      const bleibtVorher = await h.bestand(BLEIBT);

      await h.lauf(STICHTAG);

      await h.geloescht(KUNDE);
      assert.deepEqual(
        h.anbieter.workosLoeschungen().sort(),
        [...KUNDE_SUBS, KUNDE_IDP_FRUEHER].sort(),
        "WorkOS bekommt je Anmeldung des Mandanten genau ein DELETE /user_management/users/{kennung}",
      );
      assert.deepEqual(h.anbieter.stripeSchreibend(), [], "an Stripe geht keine schreibende Anfrage");
      assert.deepEqual(await h.bestand(BLEIBT), bleibtVorher, "der aktive Mandant bleibt Zeile für Zeile, wie er war");

      const audit = await auditZeilen(h.db, KUNDE);
      assert.equal(audit.length, 1, "genau eine Zeile konto_geloescht_nach_frist im audit_log");
      assert.equal(audit[0].actor_sub, "system");
      assert.match(String(audit[0].detail), /\b12\b/, "der Nachweis im audit_log nennt die Frist von 12 Monaten");
      const p = persoenlich(KUNDE);
      const verboten = [p.vorname, p.name, p.privat, p.nummer(0), ...KUNDE_SUBS, KUNDE_IDP_FRUEHER, ...KUNDE_SUBS.map(p.mail), "@"];
      for (const wert of verboten) assert.ok(!String(audit[0].detail ?? "").includes(wert), `detail im audit_log enthält nicht ${wert}`);
      assert.deepEqual(await auditZeilen(h.db, BLEIBT), [], "für den aktiven Mandanten steht keine Löschung im audit_log");
    },
  );
});

async function alteTabellenUnerreichbar(db) {
  const { rows } = await db.query("SELECT current_user AS rolle");
  await db.exec(`RESET ROLE;
    ALTER TABLE konsult_platz RENAME TO konsult_platz_unerreichbar;
    ALTER TABLE mandant_arbeit RENAME TO mandant_arbeit_unerreichbar;
    SET ROLE ${rows[0].rolle};`);
}

test("Sind die alten Tabellen konsult_platz und mandant_arbeit nicht mehr erreichbar, löscht der tägliche Lauf ein abgelaufenes Konto trotzdem vollständig und vermerkt es einmal im audit_log", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, FALL);
    },
    async (h) => {
      await alteTabellenUnerreichbar(h.db);

      await h.lauf(STICHTAG);

      await h.geloescht(FALL);
      assert.equal((await auditZeilen(h.db, FALL)).length, 1, "die Löschung steht einmal im audit_log");
    },
  );
});

test("K1b: gehört die idp_subject eines abgelaufenen Mandanten als Anmeldung oder idp_subject einem anderen Mandanten, wird der abgelaufene gelöscht, die fremde Anmeldung bei WorkOS aber nicht", async () => {
  const ANDERER = "t_anderer_aktiv";
  const ANDERER_SUB = "user_anderer";
  const ANDERER_IDP = "idp_anderer";
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, ANDERER, { subs: [ANDERER_SUB], idpSubject: ANDERER_IDP, status: "active", aboZustand: "aktiv", suspendedAt: null });
      await mandantAnlegen(db, "t_x_mit_fremdem_login", { subs: ["sub_x1"], idpSubject: ANDERER_SUB });
      await mandantAnlegen(db, "t_x_mit_fremder_idp", { subs: ["sub_x2"], idpSubject: ANDERER_IDP });
    },
    async (h) => {
      const andererVorher = await h.bestand(ANDERER);

      await h.lauf(STICHTAG);

      await h.geloescht("t_x_mit_fremdem_login");
      await h.geloescht("t_x_mit_fremder_idp");
      assert.deepEqual(h.anbieter.workosLoeschungen().sort(), ["sub_x1", "sub_x2"], "nur die eigenen Anmeldungen der gelöschten Mandanten gehen an WorkOS");
      assert.deepEqual(await h.bestand(ANDERER), andererVorher, "Account, Session und Daten des anderen Mandanten bleiben");
    },
  );
});

test("K3: einen Tag vor Ablauf der 12 Monate bleibt alles erhalten, ein Mandant mit einem Tag älterer Sperre wird im selben Lauf gelöscht", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, KUNDE);
      await mandantAnlegen(db, KONTROLLE, { suspendedAt: GESPERRT_EINEN_TAG_FRUEHER });
    },
    async (h) => {
      const vorher = await h.bestand(KUNDE);

      await h.lauf(TAG_DAVOR);

      await bleibtUnveraendert(h, { tenant: KUNDE, vorher, subs: [`sub_login_${KUNDE}`] });
      await h.geloescht(KONTROLLE);
      assert.deepEqual(h.anbieter.workosLoeschungen(), [KONTROLLE_SUB]);
    },
  );
});

const FALL = "t_fall";
const FALL_SUB = `sub_login_${FALL}`;

const OFFENE_BEZAHLSEITE = { id: "cs_offen", object: "checkout.session", status: "open" };

const STRIPE_FAELLE = [
  { name: "Stripe antwortet beim Lesen der Abos mit 500", antwort: { abosStatus: HTTP_FEHLER } },
  { name: "Stripe antwortet beim Lesen offener Checkout-Sitzungen mit 500", antwort: { sitzungenStatus: HTTP_FEHLER } },
  { name: "Stripe meldet ein Abo active", antwort: { abos: [stripeAbo({ id: aboVon(FALL), status: "active" })] } },
  { name: "Stripe meldet ein Abo past_due", antwort: { abos: [stripeAbo({ id: aboVon(FALL), status: "past_due" })] } },
  { name: "Stripe liefert keine Abos (weiss_nicht)", antwort: { abos: [] } },
  {
    name: "Stripe liefert nur ein beendetes Abo, das nicht das gespeicherte ist",
    antwort: { abos: [stripeAbo({ id: `${aboVon(FALL)}_fremd`, status: "canceled" })] },
  },
  {
    name: "Stripe liefert zwei laufende Abos (zwei_laufende)",
    antwort: { abos: [stripeAbo({ id: aboVon(FALL), status: "active" }), stripeAbo({ id: `${aboVon(FALL)}_zwei`, status: "active" })] },
  },
  { name: "Stripe meldet eine offene Checkout-Sitzung", antwort: { sitzungen: [OFFENE_BEZAHLSEITE] } },
];

for (const fall of STRIPE_FAELLE) {
  test(`K4: ${fall.name}, dann wird nichts gelöscht und nichts am Konto geändert; der nächste Lauf mit beendetem Abo löscht`, async () => {
    await mitHermes(
      async (db) => {
        await mandantAnlegen(db, FALL);
        await mandantAnlegen(db, KONTROLLE);
      },
      async (h) => {
        h.anbieter.stripeFuer(FALL, fall.antwort);
        const vorher = await h.bestand(FALL);

        await h.lauf(STICHTAG);

        await bleibtUnveraendert(h, { tenant: FALL, vorher, subs: [FALL_SUB] });
        await h.geloescht(KONTROLLE);
        assert.deepEqual(h.anbieter.stripeSchreibend(), [], "an Stripe geht keine schreibende Anfrage");

        h.anbieter.stripeNormal(FALL);
        await h.lauf(STICHTAG);

        await h.geloescht(FALL);
        assert.ok(h.anbieter.workosLoeschungen().includes(FALL_SUB), "der zweite Lauf löscht auch die Anmeldung bei WorkOS");
      },
    );
  });
}

test("Zahlt der Kunde auf einer offenen Bezahlseite, während der Löschlauf sein Konto bei Stripe prüft, bleiben Konto und WorkOS-Anmeldung; ein anderes abgelaufenes Konto wird im selben Lauf gelöscht", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, FALL);
      await mandantAnlegen(db, KONTROLLE);
    },
    async (h) => {
      h.anbieter.stripeFuer(FALL, { abos: beendet(FALL), sitzungen: [OFFENE_BEZAHLSEITE] });
      let bezahlt = false;
      h.anbieter.nachErsterStripeAbfrage.set(FALL, () => {
        bezahlt = true;
        h.anbieter.stripeFuer(FALL, { abos: [...beendet(FALL), stripeAbo({ id: `${aboVon(FALL)}_neu`, status: "active" })], sitzungen: [] });
      });
      const vorher = await h.bestand(FALL);

      await h.lauf(STICHTAG);

      assert.ok(bezahlt, "Testaufbau: der Kunde hat während des Laufs bezahlt");
      await bleibtUnveraendert(h, { tenant: FALL, vorher, subs: [FALL_SUB] });
      await h.geloescht(KONTROLLE);
    },
  );
});

const KONTO_FAELLE = [
  { name: "stripe_customer_id fehlt", anlage: { kunde: null } },
  { name: "abo_zustand ist aktiv, obwohl Stripe canceled meldet", anlage: { aboZustand: "aktiv" } },
  { name: "abo_zustand ist zahlung_offen, obwohl Stripe canceled meldet", anlage: { aboZustand: "zahlung_offen" } },
  { name: "suspended_at ist nicht lesbar (kaputt)", anlage: { suspendedAt: "kaputt" } },
  { name: "suspended_at ist kein gültiger Zeitpunkt (2025-13-45T00:00:00Z)", anlage: { suspendedAt: "2025-13-45T00:00:00Z" } },
  { name: "suspended_at ist eine bloße Zahl (1)", anlage: { suspendedAt: "1" } },
];

for (const fall of KONTO_FAELLE) {
  test(`K4, KD: ${fall.name}, dann wird nichts gelöscht und nichts am Konto geändert, ein abgelaufener Mandant im selben Lauf wird gelöscht`, async () => {
    await mitHermes(
      async (db) => {
        await mandantAnlegen(db, FALL, fall.anlage);
        await mandantAnlegen(db, KONTROLLE);
      },
      async (h) => {
        const vorher = await h.bestand(FALL);

        await h.lauf(STICHTAG);

        await bleibtUnveraendert(h, { tenant: FALL, vorher, subs: [FALL_SUB] });
        await h.geloescht(KONTROLLE);
      },
    );
  });
}

const NUMMERN_FAELLE = [
  { name: "eine Nummer steht auf active", anlage: { nummern: ["released", "active"] }, freigeben: `UPDATE number SET status = 'released' WHERE tenant_id = $1` },
  { name: "eine Nummer steht auf failed", anlage: { nummern: ["failed"] }, freigeben: `UPDATE number SET status = 'released' WHERE tenant_id = $1` },
  { name: "eine Nummer steht auf provisioning", anlage: { nummern: ["provisioning"] }, freigeben: `UPDATE number SET status = 'released' WHERE tenant_id = $1` },
  { name: "number_release_pending ist true", anlage: { freigabeOffen: true }, freigeben: `UPDATE tenant SET number_release_pending = NULL WHERE id = $1` },
  { name: "ein provisioning_job steht auf queued", anlage: { auftrag: "queued" }, freigeben: `UPDATE provisioning_job SET status = 'done' WHERE tenant_id = $1` },
];

for (const fall of NUMMERN_FAELLE) {
  test(`K5: ${fall.name}, dann wartet das Löschen; nach der Freigabe löscht der nächste Lauf`, async () => {
    await mitHermes(
      async (db) => {
        await mandantAnlegen(db, FALL, fall.anlage);
        await mandantAnlegen(db, KONTROLLE);
      },
      async (h) => {
        const vorher = await h.bestand(FALL);

        await h.lauf(STICHTAG);

        await bleibtUnveraendert(h, { tenant: FALL, vorher, subs: [FALL_SUB] });
        await h.geloescht(KONTROLLE);

        await kontext(h.db, FALL);
        await h.db.query(fall.freigeben, [FALL]);
        await h.lauf(STICHTAG);

        await h.geloescht(FALL);
        assert.ok(h.anbieter.workosLoeschungen().includes(FALL_SUB));
      },
    );
  });
}

const OFFENES_AUFLEGEN_SQL = `INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um) VALUES ($1, 'callControl', 'telnyx', $2, $3, now())`;
const AUFLEGEN_DES_MANDANTEN_SQL = "SELECT leitung FROM leitung_auflegen WHERE tenant_id = $1";
const AUFLEGEN_BESTAETIGT_SQL = "DELETE FROM leitung_auflegen WHERE leitung = $1";
const OFFENE_LEITUNG = `cc_offen_${FALL}`;

test("9010 K9: ist für den Mandanten noch das Auflegen einer Leitung offen, wird sein Konto in diesem Lauf nicht gelöscht und das Auflegen bleibt offen; ein Mandant ohne offenes Auflegen wird gelöscht; nach der Bestätigung löscht der nächste Lauf", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, FALL);
      await mandantAnlegen(db, KONTROLLE);
      await db.query(OFFENES_AUFLEGEN_SQL, [OFFENE_LEITUNG, `call_${FALL}`, FALL]);
    },
    async (h) => {
      const vorher = await h.bestand(FALL);

      await h.lauf(STICHTAG);

      await bleibtUnveraendert(h, { tenant: FALL, vorher, subs: [FALL_SUB] });
      assert.deepEqual((await h.db.query(AUFLEGEN_DES_MANDANTEN_SQL, [FALL])).rows, [{ leitung: OFFENE_LEITUNG }], "das offene Auflegen bleibt, bis Telnyx das Ende bestätigt");
      await h.geloescht(KONTROLLE);

      await h.db.query(AUFLEGEN_BESTAETIGT_SQL, [OFFENE_LEITUNG]);
      await h.lauf(STICHTAG);

      await h.geloescht(FALL);
      assert.deepEqual((await h.db.query(AUFLEGEN_DES_MANDANTEN_SQL, [FALL])).rows, []);
    },
  );
});

test("K6: antwortet WorkOS auf das DELETE mit 500, bleiben alle Zeilen des Mandanten; der nächste Lauf mit funktionierendem WorkOS löscht", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, FALL);
      await mandantAnlegen(db, KONTROLLE);
    },
    async (h) => {
      h.anbieter.workosAntwortet(FALL_SUB, HTTP_FEHLER);
      const vorher = await h.bestand(FALL);

      await h.lauf(STICHTAG);

      assert.deepEqual(await h.bestand(FALL), vorher, "nach dem Fehler bei WorkOS bleibt jede Zeile in der Datenbank");
      assert.deepEqual(await auditZeilen(h.db, FALL), []);
      await h.geloescht(KONTROLLE);

      h.anbieter.workosAntwortet(FALL_SUB, HTTP_OK);
      await h.lauf(STICHTAG);

      await h.geloescht(FALL);
      assert.equal((await auditZeilen(h.db, FALL)).length, 1);
    },
  );
});

test("K6: ist WORKOS_MANAGEMENT_API_KEY leer, geht keine Anfrage an WorkOS und nichts wird gelöscht; mit Schlüssel löscht derselbe Lauf", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, FALL);
    },
    async (h) => {
      const vorher = await h.bestand(FALL);
      config.auth.workosManagementApiKey = "";
      try {
        await h.lauf(STICHTAG);
      } finally {
        config.auth.workosManagementApiKey = WORKOS_VERWALTUNG;
      }

      assert.deepEqual(h.anbieter.workosAnfragen(), [], "ohne Schlüssel keine Anfrage an WorkOS");
      assert.deepEqual(await h.bestand(FALL), vorher, "ohne Schlüssel bleibt jede Zeile");

      await h.lauf(STICHTAG);

      await h.geloescht(FALL);
      assert.deepEqual(h.anbieter.workosLoeschungen(), [FALL_SUB]);
    },
  );
});

test("K6: kennt WorkOS die Anmeldung nicht mehr (404), gilt sie als gelöscht, und der Mandant wird gelöscht", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, FALL);
    },
    async (h) => {
      h.anbieter.workosAntwortet(FALL_SUB, HTTP_NICHT_DA);

      await h.lauf(STICHTAG);

      await h.geloescht(FALL);
      assert.equal((await auditZeilen(h.db, FALL)).length, 1);
    },
  );
});

test("K8: der Betreiber-Mandant owner wird nie gelöscht, auch wenn er 13 Monate beendet ist; ein anderer Mandant im selben Zustand wird gelöscht", async () => {
  const BETREIBER_SUB = "sub_login_betreiber";
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, BETREIBER, { subs: [BETREIBER_SUB], suspendedAt: GESPERRT_SEIT_13_MONATEN, nummern: [] });
      await mandantAnlegen(db, KONTROLLE, { suspendedAt: GESPERRT_SEIT_13_MONATEN, nummern: [] });
    },
    async (h) => {
      const vorher = await h.bestand(BETREIBER);

      await h.lauf(STICHTAG);

      await bleibtUnveraendert(h, { tenant: BETREIBER, vorher, subs: [BETREIBER_SUB] });
      await h.geloescht(KONTROLLE);
      assert.deepEqual(h.anbieter.workosLoeschungen(), [KONTROLLE_SUB]);
    },
  );
});

test("Neue Sperre während des Laufs: wird ein Kandidat, bevor er dran ist, wieder bezahlt und neu gesperrt, beginnen seine 12 Monate neu, und er wird nicht gelöscht", async () => {
  const ZUERST = "t_a_zuerst";
  const NEU_GESPERRT = "t_x_neu_gesperrt";
  const NEU_GESPERRT_SUB = `sub_login_${NEU_GESPERRT}`;
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, ZUERST);
      await mandantAnlegen(db, NEU_GESPERRT);
    },
    async (h) => {
      const vorher = await h.bestand(NEU_GESPERRT);
      let nachNeuerSperre;
      h.anbieter.beimAboLesen.set(ZUERST, async () => {
        await h.db.query(`UPDATE tenant SET suspended_at = $2 WHERE id = $1`, [NEU_GESPERRT, STICHTAG]);
        nachNeuerSperre = await h.bestand(NEU_GESPERRT);
      });

      await h.lauf(STICHTAG);

      await h.geloescht(ZUERST);
      assert.ok(nachNeuerSperre, "die neue Sperre wurde während des Laufs gesetzt");
      assert.equal(nachNeuerSperre.tenant[0].suspended_at, STICHTAG, "die neue Sperre beginnt am Stichtag");
      for (const tabelle of MANDANTEN_TABELLEN) {
        assert.deepEqual(nachNeuerSperre[tabelle], vorher[tabelle], `${tabelle}: die neue Sperre ändert nur die Zeile tenant`);
      }
      await bleibtUnveraendert(h, { tenant: NEU_GESPERRT, vorher: nachNeuerSperre, subs: [NEU_GESPERRT_SUB] });
    },
  );
});

async function mitMitschnitt(arbeit) {
  const zeilen = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  for (const art of Object.keys(original)) console[art] = (...teile) => zeilen.push(teile.map(String).join(" "));
  try {
    await arbeit();
  } finally {
    Object.assign(console, original);
  }
  return zeilen;
}

test("Zahlt der Kunde, während seine Anmeldung bei WorkOS gelöscht wird, bleibt der Mandant ohne Audit-Zeile, und das Log meldet es mit Mandanten-Kennung und Grund, ohne persönliche Daten", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, FALL);
    },
    async (h) => {
      h.anbieter.beimWorkosLoeschen.set(FALL_SUB, () =>
        h.db.query(`UPDATE tenant SET status = 'active', abo_zustand = 'aktiv', suspended_at = NULL WHERE id = $1`, [FALL]),
      );
      const vorher = await h.bestand(FALL);

      const log = await mitMitschnitt(() => h.lauf(STICHTAG));

      const nachher = await h.bestand(FALL);
      assert.equal(nachher.tenant.length, 1, "der zahlende Mandant ist noch da");
      assert.equal(nachher.tenant[0].abo_zustand, "aktiv");
      for (const tabelle of MANDANTEN_TABELLEN) assert.deepEqual(nachher[tabelle], vorher[tabelle], `${tabelle}: jede Zeile des zahlenden Mandanten bleibt`);
      assert.deepEqual(await auditZeilen(h.db, FALL), [], "keine Löschung im audit_log");

      const meldungen = log.filter((zeile) => zeile.includes("[konto-loeschen]") && zeile.includes(`tenant=${FALL}`));
      assert.ok(
        meldungen.some((zeile) => /grund=\S+/.test(zeile)),
        `das Log meldet, dass ${FALL} nach dem Löschen bei WorkOS nicht mehr gelöscht werden durfte (Zeilen: ${JSON.stringify(meldungen)})`,
      );
      const p = persoenlich(FALL);
      for (const wert of [p.vorname, p.name, p.privat, p.nummer(0), FALL_SUB, p.mail(FALL_SUB), "@"]) {
        for (const zeile of meldungen) assert.ok(!zeile.includes(wert), `die Meldung enthält nicht ${wert}`);
      }
    },
  );
});

const LOESCHEN_SCHEITERT = "test_tenant_loeschen_scheitert";

test("K7: scheitert das Löschen in der Datenbank nach dem ersten DELETE, bleibt jede Zeile des Mandanten samt profile und anruf_frist, ohne audit_log; der nächste Lauf löscht vollständig, und das 404 von WorkOS gilt dann als gelöscht", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, FALL);
      await mandantAnlegen(db, KONTROLLE);
    },
    async (h) => {
      await h.db.exec(
        `CREATE FUNCTION ${LOESCHEN_SCHEITERT}() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN IF OLD.id = '${FALL}' THEN RAISE EXCEPTION 'Test: Löschen in tenant scheitert'; END IF; RETURN OLD; END $$;
         CREATE TRIGGER ${LOESCHEN_SCHEITERT} BEFORE DELETE ON tenant FOR EACH ROW EXECUTE FUNCTION ${LOESCHEN_SCHEITERT}();`,
      );
      const vorher = await h.bestand(FALL);

      await h.lauf(STICHTAG);

      assert.ok(h.anbieter.workosLoeschungen().includes(FALL_SUB), "Ausgangslage: die Anmeldung bei WorkOS ist schon gelöscht, als die Datenbank scheitert");
      assert.deepEqual(await h.bestand(FALL), vorher, "nach dem gescheiterten Löschen steht jede Zeile des Mandanten noch da, auch die in Tabellen ohne Fremdschlüssel");
      assert.deepEqual(await auditZeilen(h.db, FALL), [], "keine Löschung im audit_log");
      await h.geloescht(KONTROLLE);

      await h.db.exec(`DROP TRIGGER ${LOESCHEN_SCHEITERT} ON tenant; DROP FUNCTION ${LOESCHEN_SCHEITERT}();`);
      h.anbieter.workosAntwortet(FALL_SUB, HTTP_NICHT_DA);
      h.anbieter.vergessen();

      await h.lauf(STICHTAG);

      await h.geloescht(FALL);
      assert.deepEqual(h.anbieter.workosLoeschungen(), [FALL_SUB], "der zweite Lauf fragt WorkOS erneut und nimmt das 404 als gelöscht");
      assert.equal((await auditZeilen(h.db, FALL)).length, 1, "die vollständige Löschung steht einmal im audit_log");
    },
  );
});

test("Startet Hermes neu, während ein Konto zum Löschen fällig ist, wird beim Start nichts gelöscht; erst der tägliche Lauf löscht es", async () => {
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, FALL);
    },
    async (h) => {
      const beimStartGeloescht = new Promise((geloescht) => {
        h.anbieter.beimWorkosLoeschen.set(FALL_SUB, geloescht);
      });
      stelleUhr(STICHTAG);
      await kontext(h.db, BETREIBER);

      const neuGestartet = await hermesStarten(h.db);
      await Promise.race([beimStartGeloescht, verstrichen(STARTLAUF_HAETTE_GELOESCHT_MS)]);

      assert.deepEqual(h.anbieter.workosLoeschungen(), [], "der Start schickt kein DELETE an WorkOS");
      assert.equal((await h.bestand(FALL)).tenant.length, 1, "nach dem Start ist der Mandant noch da");
      assert.deepEqual(await auditZeilen(h.db, FALL), [], "nach dem Start steht keine Löschung im audit_log");

      await neuGestartet.lauf(STICHTAG);

      await h.geloescht(FALL);
      assert.deepEqual(h.anbieter.workosLoeschungen(), [FALL_SUB]);
    },
  );
});

test("Das Log nennt dem Betreiber jedes Konto, dessen Löschung scheitert, mit Kennung und Grund, ohne persönliche Daten; ein Konto, das nur auf die Freigabe seiner Nummer wartet, erscheint nicht", async () => {
  const WORKOS_KAPUTT = "t_workos_kaputt";
  const DATUM_KAPUTT = "t_datum_kaputt";
  const WARTET = "t_wartet";
  await mitHermes(
    async (db) => {
      await mandantAnlegen(db, WORKOS_KAPUTT);
      await mandantAnlegen(db, DATUM_KAPUTT, { suspendedAt: "kaputt" });
      await mandantAnlegen(db, WARTET, { nummern: ["active"] });
    },
    async (h) => {
      h.anbieter.workosAntwortet(`sub_login_${WORKOS_KAPUTT}`, HTTP_FEHLER);

      const log = await mitMitschnitt(() => h.lauf(STICHTAG));

      for (const tenant of [WORKOS_KAPUTT, DATUM_KAPUTT]) {
        const meldungen = log.filter((zeile) => zeile.includes(`tenant=${tenant}`));
        assert.ok(
          meldungen.some((zeile) => /grund=\S+/.test(zeile)),
          `das Log nennt ${tenant} mit dem Grund, warum es nicht gelöscht wurde (Zeilen: ${JSON.stringify(log)})`,
        );
        const p = persoenlich(tenant);
        const sub = `sub_login_${tenant}`;
        for (const wert of [p.vorname, p.name, p.privat, p.nummer(0), sub, p.mail(sub), "@"]) {
          for (const zeile of meldungen) assert.ok(!zeile.includes(wert), `die Meldung zu ${tenant} enthält nicht ${wert}`);
        }
      }
      assert.deepEqual(log.filter((zeile) => zeile.includes(WARTET)), [], "ein nur wartendes Konto ist kein Fehler und steht nicht im Log");
    },
  );
});

test("Löscht der Lauf eine Anmeldung bei WorkOS, zählt die Messung für den Betreiber genau einen gelungenen Aufruf workos/nutzer-loeschen", async () => {
  await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await mitHermes(
      async (db) => {
        await mandantAnlegen(db, FALL);
      },
      async (h) => {
        await h.lauf(STICHTAG);
        await h.geloescht(FALL);
      },
    );
    await telemetrie.spuele();

    assert.deepEqual(
      zaehlerPunkte(exporte).filter((punkt) => punkt.anbieter === "workos"),
      [{ anbieter: "workos", vorgang: "nutzer-loeschen", ergebnis: "ok", wert: 1 }],
    );
  });
});
