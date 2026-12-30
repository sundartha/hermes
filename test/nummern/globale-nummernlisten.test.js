import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const GROSSZUEGIGE_FRIST_MS = 60_000;
const KUNDE = "t_global_kunde";
const ZWEITER = "t_global_zweiter";

function runnerFuer(db, zaehler = { an: false, abfragen: 0, kaputt: false }) {
  const stand = zaehler;
  return {
    withClient: (arbeit) =>
      arbeit({
        query: async (text, werte) => {
          if (stand.kaputt) throw new Error("Datenbank nicht erreichbar");
          if (stand.an) stand.abfragen += 1;
          return db.query(text, werte);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
}

const kontext = (db, mandant) => db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);

async function instanz(db, zaehler) {
  const store = makePgStore(runnerFuer(db, zaehler), { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS });
  await store.init();
  return store;
}

async function mandantAnlegen(db, id) {
  await kontext(db, id);
  const { stripePlanSlug, stripeCurrentPeriodStart } = kontingentSaat();
  await db.query(
    "INSERT INTO tenant (id, status, idp_subject, country, abo_zustand, stripe_plan_slug, stripe_current_period_start) VALUES ($1, 'active', $1, 'US', 'aktiv', $2, $3)",
    [id, stripePlanSlug, stripeCurrentPeriodStart],
  );
}

async function nummerSchreiben(db, { id, mandant, status, e164 = null, anbieterId = null, registrierung = null }) {
  await kontext(db, mandant);
  await db.query(
    "INSERT INTO number (id, tenant_id, e164, provider, status, country, provider_number_id, provider_agent_phone_number_id) VALUES ($1, $2, $3, 'telnyx', $4, 'US', $5, $6)",
    [id, mandant, e164, status, anbieterId, registrierung],
  );
}

async function freigeben(db, { id, mandant }) {
  await kontext(db, mandant);
  await db.query("UPDATE number SET status = 'released', e164 = NULL WHERE id = $1", [id]);
}

async function datenbank() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await instanz(db);
  return db;
}

const ids = (nummern) => nummern.map(({ id }) => id).sort();

test("Kriterium 1: aktiveNummern zeigt eine Nummer, die eine andere Instanz nach dem Start aktiviert hat, und keine, die sie inzwischen freigegeben hat", async () => {
  const db = await datenbank();
  await mandantAnlegen(db, KUNDE);
  await mandantAnlegen(db, ZWEITER);
  await nummerSchreiben(db, { id: "num_alt", mandant: KUNDE, status: "active", e164: "+12025550301" });
  const b = await instanz(db);
  assert.deepEqual(ids(await speicherBereiche(b).nummern.aktiveNummern()), ["num_alt"], "Ausgangslage: B kennt die alte Nummer");

  await freigeben(db, { id: "num_alt", mandant: KUNDE });
  await nummerSchreiben(db, { id: "num_neu", mandant: ZWEITER, status: "active", e164: "+12025550302" });
  await nummerSchreiben(db, { id: "num_kauf", mandant: KUNDE, status: "provisioning" });
  await nummerSchreiben(db, { id: "num_gescheitert", mandant: ZWEITER, status: "failed" });

  assert.deepEqual(
    ids(await speicherBereiche(b).nummern.aktiveNummern()),
    ["num_neu"],
    "B muss den Stand der Datenbank liefern: die neue aktive Nummer, nicht die freigegebene, nicht die im Kauf, nicht die gescheiterte",
  );
});

test("Kriterium 1: ist die Datenbank nicht lesbar, liefert aktiveNummern keinen alten Stand aus der Kopie, sondern einen Fehler", async () => {
  const db = await datenbank();
  await mandantAnlegen(db, KUNDE);
  await nummerSchreiben(db, { id: "num_kopie", mandant: KUNDE, status: "active", e164: "+12025550303" });
  const zaehler = { an: false, abfragen: 0, kaputt: false };
  const b = await instanz(db, zaehler);
  zaehler.kaputt = true;
  await assert.rejects(speicherBereiche(b).nummern.aktiveNummern(), /Datenbank nicht erreichbar/);
});

test("Kriterium 1: der stuendliche Abgleich sieht einen haengenden Kauf, den eine andere Instanz nach dem Start begonnen hat", async () => {
  const db = await datenbank();
  await mandantAnlegen(db, KUNDE);
  const b = await instanz(db);
  assert.deepEqual(await speicherBereiche(b).nummernkauf.mandantenMitHaengenderNummer(), [], "Ausgangslage: kein Kauf");

  await nummerSchreiben(db, { id: "num_haengt", mandant: KUNDE, status: "provisioning" });

  assert.deepEqual(await speicherBereiche(b).nummernkauf.mandantenMitHaengenderNummer(), [KUNDE]);
});

test("Kriterium 1: der Nummern-Abgleich kauft nicht fuer einen Kunden, dem eine andere Instanz schon eine Nummer gegeben hat, und erkennt eine freigegebene", async () => {
  const db = await datenbank();
  await mandantAnlegen(db, KUNDE);
  await mandantAnlegen(db, ZWEITER);
  await nummerSchreiben(db, { id: "num_zweiter", mandant: ZWEITER, status: "active", e164: "+12025550304" });
  const b = await instanz(db);
  assert.deepEqual(await speicherBereiche(b).nummernkauf.aktiveKundenOhneNummer(), [KUNDE], "Ausgangslage: nur KUNDE ohne Nummer");

  await nummerSchreiben(db, { id: "num_kunde", mandant: KUNDE, status: "active", e164: "+12025550305" });
  await freigeben(db, { id: "num_zweiter", mandant: ZWEITER });

  assert.deepEqual(
    await speicherBereiche(b).nummernkauf.aktiveKundenOhneNummer(),
    [ZWEITER],
    "KUNDE hat jetzt eine Nummer, ZWEITER hat seine verloren",
  );
});

async function abfragenBei(mandantenzahl, lesen) {
  const db = await datenbank();
  for (let nr = 0; nr < mandantenzahl; nr += 1) {
    const mandant = `t_zaehl_${String(nr).padStart(2, "0")}`;
    await mandantAnlegen(db, mandant);
    await nummerSchreiben(db, { id: `num_zaehl_${nr}`, mandant, status: "active", e164: `+1202555${1000 + nr}`, anbieterId: `tel_${nr}` });
  }
  const zaehler = { an: false, abfragen: 0, kaputt: false };
  const b = await instanz(db, zaehler);
  zaehler.an = true;
  const ergebnis = await lesen(speicherBereiche(b));
  zaehler.an = false;
  return { abfragen: zaehler.abfragen, ergebnis };
}

test("Kriterium 7: bekannteNummern braucht bei 1 und bei 25 Mandanten gleich viele Abfragen", async () => {
  const lesen = (bereiche) => bereiche.nummernkauf.bekannteNummern();
  const beiEinem = await abfragenBei(1, lesen);
  const beiVielen = await abfragenBei(25, lesen);
  assert.equal(beiVielen.ergebnis.length, 25, "Positivkontrolle: alle 25 Nummern sind bekannt");
  assert.ok(beiEinem.abfragen > 0);
  assert.equal(beiVielen.abfragen, beiEinem.abfragen, `Abfragen bei 1 Mandant: ${beiEinem.abfragen}, bei 25: ${beiVielen.abfragen}`);
});

test("Kriterium 1/7: aktiveNummern liest die Datenbank und braucht bei 1 und bei 25 Mandanten gleich viele Abfragen", async () => {
  const lesen = (bereiche) => bereiche.nummern.aktiveNummern();
  const beiEinem = await abfragenBei(1, lesen);
  const beiVielen = await abfragenBei(25, lesen);
  assert.equal(beiVielen.ergebnis.length, 25, "Positivkontrolle: alle 25 aktiven Nummern");
  assert.ok(beiEinem.abfragen > 0, `aktiveNummern muss die Datenbank lesen (Abfragen: ${beiEinem.abfragen})`);
  assert.equal(beiVielen.abfragen, beiEinem.abfragen, `Abfragen bei 1 Mandant: ${beiEinem.abfragen}, bei 25: ${beiVielen.abfragen}`);
});

test("Kriterium 7: bekannteNummern liefert wie bisher die nicht freigegebenen Nummern aller Mandanten und die offenen Plattform-Bindungen, auch was eine andere Instanz nach dem Start schrieb", async () => {
  const db = await datenbank();
  await mandantAnlegen(db, KUNDE);
  await mandantAnlegen(db, ZWEITER);
  const b = await instanz(db);

  await nummerSchreiben(db, { id: "num_aktiv", mandant: KUNDE, status: "active", e164: "+12025550311", anbieterId: "tel_aktiv" });
  await nummerSchreiben(db, { id: "num_kauf", mandant: ZWEITER, status: "provisioning", anbieterId: "tel_kauf" });
  await nummerSchreiben(db, { id: "num_weg", mandant: ZWEITER, status: "active", e164: "+12025550312", anbieterId: "tel_weg" });
  await freigeben(db, { id: "num_weg", mandant: ZWEITER });
  await db.query(
    `INSERT INTO platform_number_use (id, e164, purpose, provider, provider_number_id, released_at)
     VALUES ('pnu_offen', '+12025550313', 'alert_sms_sender', 'telnyx', 'tel_plattform', NULL),
            ('pnu_zu', '+12025550314', 'alert_sms_sender', 'telnyx', 'tel_plattform_alt', now())`,
  );

  const bekannte = await speicherBereiche(b).nummernkauf.bekannteNummern();
  const sortiert = [...bekannte].sort((x, y) => String(x.anbieterId).localeCompare(String(y.anbieterId)));
  assert.deepEqual(sortiert, [
    { anbieterId: "tel_aktiv", e164: "+12025550311", offeneNummerId: null },
    { anbieterId: "tel_kauf", e164: null, offeneNummerId: "num_kauf" },
    { anbieterId: "tel_plattform", e164: "+12025550313", offeneNummerId: null },
  ]);
});
