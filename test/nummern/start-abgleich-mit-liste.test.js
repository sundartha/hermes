import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { zugangsFingerabdruck } from "../../src/begriffe/inbound-path-decision.ts";
import { adminAdresse, nebenherBis, starteHermesAufPostgresBisAustritt, starteHermesNebenher } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { LISTE_ABFRAGEN, falscherSipBenutzer, nummernEintrag, starteNummernkonto } from "../gemeinsam/el-nummernkonto.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const FRUEHER = "2026-12-01T08:00:00.123Z";
const FINGERABDRUCK = zugangsFingerabdruck(EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER);
const BELEG = { elInboundTrunkBelegtAt: FRUEHER, elInboundTrunkZugangFp: FINGERABDRUCK };
const LAUF_ZU_ENDE = /\[el-trunk\] sweep (fertig|fehler|uebersprungen).*\n/;
const REPARATUR_AN = { PROVISIONING_ENABLED: "true" };

const e164Von = (stelle) => `+1202555${String(stelle).padStart(4, "0")}`;
const kennungVon = (stelle) => `phnum_abgleich_${stelle}`;
const eintrag = (stelle, abweichung) => nummernEintrag(kennungVon(stelle), e164Von(stelle), abweichung);

const nummer = (stelle, felder = {}) => ({
  id: `num_abgleich_${stelle}`,
  tenantId: BOOTSTRAP_TENANT_ID,
  e164: e164Von(stelle),
  provider: "telnyx",
  status: "active",
  providerNumberId: `pnum_abgleich_${stelle}`,
  providerAgentPhoneNumberId: kennungVon(stelle),
  ...felder,
});

async function gleicheBeimStartAb(t, { nummern, env = {}, vorStart = [], ...konto }) {
  const { anfragen, umgebung } = await starteNummernkonto(t, konto);
  const srv = await starteHermesAufPglite({ env: { ...umgebung, ...env }, seed: seedState({ numbers: nummern }), vorStart });
  t.after(() => srv.stop());
  await srv.warteBis(t, () => LAUF_ZU_ENDE.test(srv.stdout));
  const { numbers } = await srv.leseSpeicher();
  const zeitpunktDesBelegs = (stelle) => numbers.find(({ id }) => id === `num_abgleich_${stelle}`).elInboundTrunkBelegtAt ?? null;
  return { srv, anfragen: [...anfragen], protokoll: srv.stdout, zeitpunktDesBelegs };
}

test("Stehen alle 3.000 Nummern passend in der Liste, genügt nach dem Start eine einzige Anfrage bei ElevenLabs, und jede Nummer hat danach einen Beleg", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anzahl = 3000;
  const stellen = Array.from({ length: anzahl }, (_leer, index) => index + 1);

  const { srv, anfragen, protokoll } = await gleicheBeimStartAb(t, {
    liste: stellen.map((stelle) => eintrag(stelle)),
    nummern: [nummer(1)],
    vorStart: [
      {
        text: `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
          SELECT 'num_abgleich_' || stelle, $1, '+1202555' || lpad(stelle::text, 4, '0'), 'telnyx', 'active', 'phnum_abgleich_' || stelle
          FROM generate_series(2, ${anzahl}) AS stelle`,
        werte: [BOOTSTRAP_TENANT_ID],
      },
    ],
  });

  assert.equal(anfragen.length, 1, `eine Anfrage für alle Nummern, die ersten waren: ${anfragen.slice(0, 5).join(", ")}`);
  assert.deepEqual(anfragen, [LISTE_ABFRAGEN]);
  assert.match(protokoll, /sweep fertig aktiv=3000 belegt=3000 /);
  const { rows } = await srv.sql("SELECT count(*)::int AS belegt FROM number WHERE el_inbound_trunk_belegt_at IS NOT NULL AND el_inbound_trunk_zugang_fp = $1", [FINGERABDRUCK]);
  assert.deepEqual(rows, [{ belegt: anzahl }]);
});

for (const { fall, felder } of [
  { fall: "ohne früheren Beleg", felder: {} },
  { fall: "mit einem früheren Beleg für denselben Zugang", felder: BELEG },
]) {
  test(`Steht eine Nummer ${fall} mit falschem SIP-Benutzer in der Liste, repariert Hermes genau diese, und danach hat sie einen Beleg`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { anfragen, protokoll, zeitpunktDesBelegs } = await gleicheBeimStartAb(t, {
      nummern: [nummer(1), nummer(2, felder), nummer(3)],
      liste: [eintrag(1), eintrag(2, falscherSipBenutzer(e164Von(2))), eintrag(3)],
      env: REPARATUR_AN,
    });

    assert.deepEqual(anfragen, [LISTE_ABFRAGEN, `GET ${kennungVon(2)}`, `PATCH ${kennungVon(2)}`, `GET ${kennungVon(2)}`]);
    assert.match(protokoll, /sweep fertig aktiv=3 belegt=3 repariert=1 /);
    assert.ok(zeitpunktDesBelegs(2), "die reparierte Nummer hat einen Beleg");
  });
}

test("Fehlt in der Liste die Leitung einer Nummer, liest Hermes nur diese Nummer einmal nach und ändert nichts, wenn sie passt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { anfragen, protokoll, zeitpunktDesBelegs } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1), nummer(2)],
    liste: [eintrag(1), eintrag(2, { inbound_trunk: undefined })],
    einzeln: { [kennungVon(2)]: eintrag(2) },
    env: REPARATUR_AN,
  });

  assert.deepEqual(anfragen, [LISTE_ABFRAGEN, `GET ${kennungVon(2)}`]);
  assert.match(protokoll, /sweep fertig aktiv=2 belegt=2 repariert=0 /);
  assert.ok(zeitpunktDesBelegs(2), "die nachgelesene Nummer hat einen Beleg");
});

for (const { fall, liste, fehlend, ergebnis } of [
  { fall: "eine von zwei Nummern", liste: [eintrag(1)], fehlend: [2], ergebnis: /sweep fertig aktiv=2 belegt=1 repariert=0 abweichung=1 / },
  { fall: "jede Nummer, weil sie leer ist", liste: [], fehlend: [1, 2], ergebnis: /sweep fertig aktiv=2 belegt=0 repariert=0 abweichung=2 / },
]) {
  test(`Fehlt in der Liste ${fall}, fragt Hermes nicht einzeln nach, und der Beleg der fehlenden ist weg`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { anfragen, protokoll, zeitpunktDesBelegs } = await gleicheBeimStartAb(t, {
      nummern: [nummer(1, BELEG), nummer(2, BELEG)],
      liste,
      env: REPARATUR_AN,
    });

    assert.deepEqual(anfragen, [LISTE_ABFRAGEN]);
    assert.match(protokoll, ergebnis);
    for (const stelle of fehlend) {
      assert.equal(zeitpunktDesBelegs(stelle), null);
      assert.ok(protokoll.includes(`nicht_repariert nummer_id=num_abgleich_${stelle} grund=nicht_gefunden`), protokoll);
    }
  });
}

test("Scheitert das Nachlesen einer auffälligen Nummer, bleibt ihr Beleg stehen, und sie zählt als unbekannt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { anfragen, protokoll, zeitpunktDesBelegs } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1), nummer(2, BELEG)],
    liste: [eintrag(1), eintrag(2, falscherSipBenutzer(e164Von(2)))],
    einzeln: { [kennungVon(2)]: 503 },
    env: REPARATUR_AN,
  });

  assert.deepEqual(anfragen, [LISTE_ABFRAGEN, `GET ${kennungVon(2)}`]);
  assert.match(protokoll, /sweep fertig aktiv=2 belegt=1 repariert=0 abweichung=0 unbekannt=1 /);
  assert.equal(zeitpunktDesBelegs(2), FRUEHER);
});

test("Nennt die Liste eine Kennung als Zahl, erkennt Hermes die Nummer trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { anfragen, protokoll } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1, { providerAgentPhoneNumberId: "12345" })],
    liste: [nummernEintrag(12345, e164Von(1))],
  });

  assert.deepEqual(anfragen, [LISTE_ABFRAGEN]);
  assert.match(protokoll, /sweep fertig aktiv=1 belegt=1 /);
});

test("Ist keine aktive Nummer bei ElevenLabs registriert, fragt Hermes dort nichts ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { anfragen, protokoll } = await gleicheBeimStartAb(t, { nummern: [nummer(1, { providerAgentPhoneNumberId: null })] });

  assert.deepEqual(anfragen, []);
  assert.match(protokoll, /sweep fertig aktiv=1 .*ohne_registrierung=1 /);
});

test("Stimmen Liste und Belege schon überein, schreibt der Start nichts an den Nummern", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv, protokoll, zeitpunktDesBelegs } = await gleicheBeimStartAb(t, {
    nummern: [nummer(1, BELEG), nummer(2, BELEG)],
    liste: [eintrag(1), eintrag(2)],
    vorStart: [
      "CREATE SEQUENCE probe_belege_geschrieben",
      `CREATE FUNCTION probe_beleg_zaehlen() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
        AS $$ BEGIN PERFORM nextval('public.probe_belege_geschrieben'); RETURN NULL; END $$`,
      `CREATE TRIGGER probe_beleg_zaehlen BEFORE UPDATE OF el_inbound_trunk_belegt_at ON number
        FOR EACH STATEMENT EXECUTE FUNCTION probe_beleg_zaehlen()`,
    ].map((text) => ({ text })),
  });

  assert.match(protokoll, /sweep fertig aktiv=2 belegt=2 /);
  const { rows } = await srv.sql("SELECT is_called AS geschrieben FROM probe_belege_geschrieben");
  assert.deepEqual(rows, [{ geschrieben: false }], "auch kein Schreibversuch, der am Ende nichts ändert");
  assert.deepEqual([1, 2].map(zeitpunktDesBelegs), [FRUEHER, FRUEHER]);
});

const VIELE = 40;
const ERLAUBT_GLEICHZEITIG = 2;
const SCHREIBT_SPERRE = 9_474_001;
const TOR_SPERRE = 9_474_002;
const DEPLOY_TOKEN = "start-abgleich-deploy-token-mindestens-32";
const ANDERE_ZUGRIFFE = 5;
const ZUGRIFF_FRIST_MS = 5_000;

const SCHREIBENDE_SQL = `SELECT count(*)::int AS anzahl FROM pg_locks
  WHERE locktype = 'advisory' AND granted AND objid = ${SCHREIBT_SPERRE}
    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;

const LANGSAM_SCHREIBEN_SQL = `
  CREATE SEQUENCE probe_gleichzeitig MINVALUE 0;
  CREATE FUNCTION probe_langsam() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
  DECLARE offen int;
  BEGIN
    PERFORM pg_advisory_xact_lock_shared(${SCHREIBT_SPERRE});
    PERFORM pg_advisory_xact_lock_shared(${TOR_SPERRE});
    PERFORM pg_sleep(0.02);
    ${SCHREIBENDE_SQL.replace("AS anzahl", "INTO offen")};
    IF offen > (SELECT last_value FROM public.probe_gleichzeitig) THEN PERFORM setval('public.probe_gleichzeitig', offen); END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER probe_langsam BEFORE UPDATE OF el_inbound_trunk_belegt_at ON number FOR EACH ROW EXECUTE FUNCTION probe_langsam();`;

async function bestandMitLangsamenBelegen(verbindung, { belegt }) {
  await verbindung.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id, el_inbound_trunk_belegt_at, el_inbound_trunk_zugang_fp)
      SELECT 'num_abgleich_' || stelle, $1, '+1202555' || lpad(stelle::text, 4, '0'), 'telnyx', 'active', 'phnum_abgleich_' || stelle, $2::timestamptz, $3::text
      FROM generate_series(1, ${VIELE}) AS stelle`,
    [BOOTSTRAP_TENANT_ID, belegt ? FRUEHER : null, belegt ? FINGERABDRUCK : null],
  );
  await verbindung.query(LANGSAM_SCHREIBEN_SQL);
}

async function fragtDatenbankAb(instanz) {
  const [, basis] = /laeuft auf (http:\/\/localhost:\d+)/.exec(instanz.ausgabe());
  const abruf = abrufMitFrist(`${basis}/intern/anrufe-laufend`, {
    headers: { Authorization: `Bearer ${DEPLOY_TOKEN}` },
    signal: AbortSignal.timeout(ZUGRIFF_FRIST_MS),
  });
  return abruf.then((antwort) => antwort.status, (fehler) => fehler.name);
}

for (const { fall, belegt, liste, mitBeleg } of [
  { fall: "gesetzt", belegt: false, liste: Array.from({ length: VIELE }, (_leer, index) => eintrag(index + 1)), mitBeleg: VIELE },
  { fall: "gelöscht", belegt: true, liste: [], mitBeleg: 0 },
]) {
  test(`Werden beim Start viele Belege ${fall} und ist die Datenbank langsam, kommen andere Zugriffe von Hermes durch, weil höchstens ${ERLAUBT_GLEICHZEITIG} Belege gleichzeitig geschrieben werden`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    await starteHermesAufPostgresBisAustritt(db.adresse);
    const { umgebung } = await starteNummernkonto(t, { liste });
    await mitVerbindung(adminAdresse(db.adresse), async (verwaltung) => {
      await bestandMitLangsamenBelegen(verwaltung, { belegt });
      const schreibende = async () => {
        const { rows: [zeile] } = await verwaltung.query(SCHREIBENDE_SQL);
        return zeile.anzahl;
      };
      const sperren = await sperrAenderungen(t, db.adresse);
      await verwaltung.query("SELECT pg_advisory_lock($1::bigint)", [TOR_SPERRE]);

      const [instanz] = starteHermesNebenher(t, db.adresse, [{ ...umgebung, HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN }]);
      assert.equal(await instanz.bereit, true, instanz.ausgabe());
      await nebenherBis(t, { instanzen: [instanz], quellen: [sperren] }, async () => (await schreibende()) >= ERLAUBT_GLEICHZEITIG);
      const andere = [];
      for (let zugriff = 0; zugriff < ANDERE_ZUGRIFFE; zugriff += 1) andere.push(await fragtDatenbankAb(instanz));
      const wartend = await schreibende();
      await verwaltung.query("SELECT pg_advisory_unlock($1::bigint)", [TOR_SPERRE]);
      await nebenherBis(t, { instanzen: [instanz] }, () => LAUF_ZU_ENDE.test(instanz.ausgabe()));

      assert.deepEqual(andere, andere.map(() => 200), `andere Zugriffe kommen durch, während ${wartend} Belege geschrieben werden`);
      const { rows: [gemessen] } = await verwaltung.query("SELECT last_value::int AS hoechstens FROM probe_gleichzeitig");
      assert.equal(gemessen.hoechstens, ERLAUBT_GLEICHZEITIG, "so viele Belege wurden höchstens gleichzeitig geschrieben");
      const { rows: [bestand] } = await verwaltung.query("SELECT count(el_inbound_trunk_belegt_at)::int AS belegt FROM number");
      assert.equal(bestand.belegt, mitBeleg, "am Ende stimmt jeder Beleg");
    });
  });
}
