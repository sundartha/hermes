import assert from "node:assert/strict";
import { cpSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { befuelle } from "../last/bestand-welt.js";
import { adresseMitTls, KENNWORT, ohnePostgresServer, starteServer } from "../last/lastdatenbank-welt.js";
import { migrationenStarten } from "../pg-helpers.js";
import { mitVerbindung } from "./echtes-postgres.js";
import { gibSystemLeser, SYSTEM_LESER } from "./system-leser.js";
import { neuerTempOrdner } from "./temp-ordner.mjs";

const MIGRATIONEN = fileURLToPath(new URL("../../src/db/migrations", import.meta.url));
const DATEI_ENDUNG = "_system_leser.sql";
const FEHLENDES_RECHT = "42501";
const HERMES = "hermes";
const GLEICHZEITIG = ["hermes_1", "hermes_2", "hermes_3"];
const EIN_ANRUF_JE_KUNDE = ["kunde-a", "kunde-b"].map((mandant) => ({ mandant, konten: [`${mandant}@example.invalid`], anrufe: 1 }));

const TABELLEN = ["action_item", "anruf_ki_kosten", "anruf_ki_offen", "anruf_kosten", "anruf_suche_kosten", "anruf_telnyx_kosten", "call", "notification", "number", "provisioning_job", "transcript_segment", "usage_event", "vorspann_zustand"];
const SICHTEN = ["anruf_kosten_gesamt", "anruf_telnyx_stand"];
const SUMMEN_OHNE_KUNDEN = "kundenkennzahl";
const NUR_EINZELNE_SPALTEN = {
  account: ["created_at", "tenant_id"],
  instanz_lebenszeichen: ["gemeldet_um", "kennung"],
  kundenmail: ["abo_kennung", "angelegt_at", "anlass", "freigegeben_at", "tenant_id", "vertragsschluss_at"],
  telnyx_preis: ["genau", "land", "zielvorwahl"],
  tenant: ["abo_zustand", "id", "status", "stripe_plan_slug", "stripe_subscription_id", "timezone"],
};
const ZEILEN_JE_KUNDE = [
  "INSERT INTO number (id, tenant_id) VALUES ($1 || '-nummer', $1)",
  "INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key) VALUES ($1 || '-auftrag', $1, $1 || '-nummer', 'provision', 'done', $1)",
  "INSERT INTO action_item (id, tenant_id, text, type, done, created_at) VALUES ($1 || '-aufgabe', $1, 'Rückruf', 'todo', false, '2026-01-01T00:00:00Z')",
  "INSERT INTO notification (id, tenant_id, title, body, at) VALUES ($1 || '-meldung', $1, 'Anruf', 'beendet', '2026-01-01T00:00:00Z')",
  "INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at) VALUES ($1 || '-anruf-0', $1, $1, 'Guten Tag', '2099-01-01T00:00:00Z')",
  "INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, telnyx_minuten, telnyx_mikro_usd) VALUES ($1 || '-anruf-0', $1, 1, 1, 1)",
  "INSERT INTO anruf_telnyx_kosten (call_id, bein, tenant_id, kosten_mikro_usd) VALUES ($1 || '-anruf-0', 'cc_a', $1, 1)",
  `INSERT INTO anruf_ki_kosten (id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, kosten_mikro_usd)
    VALUES ($1 || '-ki', $1, $1 || '-anruf-0', 'briefing', 'modell', 1, 0, 0, 1, 1)`,
  "INSERT INTO anruf_suche_kosten (id, tenant_id, call_id, kosten_mikro_usd) VALUES ($1 || '-suche', $1, $1 || '-anruf-0', 1)",
  `INSERT INTO anruf_ki_offen (id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, grund)
    VALUES ($1 || '-ki', $1, $1 || '-anruf-0', 'briefing', 'modell', 1, 0, 0, 1, 'preis')`,
  "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1 || '-anruf-0', $1, 'agent', 'Guten Tag', '2026-01-01T00:00:00Z')",
  "INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at) VALUES ($1 || '-verbrauch', $1, 'voice_minute', 1, 1, '2026-01-01T00:00:00Z')",
];

const jeTabelle = (wert) => Object.fromEntries(TABELLEN.map((tabelle) => [tabelle, wert]));
const alsVerwalter = (server, arbeit, datenbank) => mitVerbindung(server.verwaltung(datenbank), arbeit);

const legeAnmeldungAn = (server, name, rollenrecht) =>
  alsVerwalter(server, (verwaltung) => verwaltung.query(`CREATE ROLE ${name} LOGIN NOSUPERUSER NOBYPASSRLS ${rollenrecht} PASSWORD '${KENNWORT}'`));

async function legeDatenbankAn(server, datenbank, anmeldung = HERMES) {
  await alsVerwalter(server, (verwaltung) => verwaltung.query(`CREATE DATABASE ${datenbank} OWNER ${anmeldung}`));
  return adresseMitTls(server, datenbank, { rolle: anmeldung });
}

async function ohneRollenrecht(server, name) {
  await legeAnmeldungAn(server, name, "NOCREATEROLE");
  return legeDatenbankAn(server, name, name);
}

const starte = (adresse, ordner) => mitVerbindung(adresse, (verbindung) => migrationenStarten({ query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) }, ordner));

function vorigerStand() {
  const ordner = join(neuerTempOrdner(), "migrations");
  cpSync(MIGRATIONEN, ordner, { recursive: true });
  for (const name of readdirSync(ordner).filter((datei) => datei.endsWith(DATEI_ENDUNG))) rmSync(join(ordner, name));
  return ordner;
}

function imSelbenMoment(server, starteAlle) {
  return alsVerwalter(server, async (verwaltung) => {
    await verwaltung.query("BEGIN");
    await verwaltung.query("LOCK TABLE pg_authid IN SHARE MODE");
    const laeufe = starteAlle();
    let fertig = false;
    const alle = Promise.allSettled(laeufe).finally(() => {
      fertig = true;
    });
    let wartend = 0;
    while (!fertig && wartend < laeufe.length) {
      const { rows } = await verwaltung.query("SELECT count(DISTINCT pid)::int AS wartend FROM pg_locks WHERE NOT granted");
      wartend = rows[0].wartend;
    }
    await verwaltung.query("COMMIT");
    return alle;
  });
}

async function bisMigrationWartetAuf(verwaltung, tabelle, lauf) {
  let fertig = false;
  lauf.finally(() => {
    fertig = true;
  });
  let wartet = false;
  while (!fertig && !wartet) {
    const { rows } = await verwaltung.query("SELECT 1 FROM pg_locks WHERE relation = $1::regclass AND NOT granted", [tabelle]);
    wartet = rows.length > 0;
  }
  assert.ok(wartet, `die Migration wartet auf ${tabelle}, solange Hermes dort schreibt, war: ${await Promise.race([lauf, "läuft"])}`);
}

const ergebnisVon = (arbeit) => arbeit.then(() => "gelungen", (fehler) => fehler.message);

async function schreibeWaehrendDerMigration(datenbank, adresse, tabelle) {
  await mitVerbindung(adresse, (verbindung) => verbindung.query("DELETE FROM schema_migrations WHERE name LIKE '%\\_system\\_leser'"));
  return mitVerbindung(adresse, async (verbindung) => {
    await verbindung.query("BEGIN");
    await verbindung.query("SELECT set_config('app.current_tenant', 'kunde-a', true)");
    await verbindung.query(`DELETE FROM ${tabelle} WHERE tenant_id = 'ohne-treffer'`);
    const lauf = ergebnisVon(starte(adresse));
    await alsVerwalter(server, (verwaltung) => bisMigrationWartetAuf(verwaltung, tabelle, lauf), datenbank);
    const hermesSchreibt = await ergebnisVon(kundenJeTabelle(verbindung));
    await verbindung.query("COMMIT");
    return { hermesSchreibt, migration: await lauf };
  });
}

async function mitZweiKunden(server, datenbank) {
  const adresse = await legeDatenbankAn(server, datenbank);
  await befuelle(adresse, EIN_ANRUF_JE_KUNDE);
  await mitVerbindung(adresse, async (verbindung) => {
    for (const { mandant } of EIN_ANRUF_JE_KUNDE) {
      await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
      for (const sql of ZEILEN_JE_KUNDE) await verbindung.query(sql, [mandant]);
    }
  });
  return adresse;
}

async function kundenJeTabelle(verbindung) {
  const kunden = {};
  for (const tabelle of TABELLEN) {
    const { rows } = await verbindung.query(`SELECT DISTINCT tenant_id FROM ${tabelle} ORDER BY tenant_id`);
    kunden[tabelle] = rows.map((zeile) => zeile.tenant_id);
  }
  return kunden;
}

function alsSystemLeser(adresse, arbeit) {
  return mitVerbindung(adresse, async (verbindung) => {
    await verbindung.query("BEGIN");
    await verbindung.query(`SET LOCAL ROLE ${SYSTEM_LESER}`);
    return arbeit(verbindung);
  });
}

const fehlerVon = (adresse, sql) => alsSystemLeser(adresse, (verbindung) => verbindung.query(sql).then(() => "gelungen", (fehler) => fehler.code));

const eingetragen = (server, datenbank) =>
  alsVerwalter(server, async (verwaltung) => {
    const { rows } = await verwaltung.query("SELECT name FROM schema_migrations WHERE name LIKE '%\\_system\\_leser'");
    return rows.map((zeile) => zeile.name);
  }, datenbank);

async function pruefeAbgelehnt(server, name, adresse) {
  await starte(adresse, vorigerStand());
  await assert.rejects(starte(adresse), (fehler) => {
    assert.match(fehler.message, /^Migration fehlgeschlagen \(\d{14}_system_leser\.sql\)/, "die Meldung nennt die Migrationsdatei");
    return true;
  });
  assert.deepEqual(await eingetragen(server, name), [], "die Migration gilt nicht als erledigt");
}

const ohneServer = ohnePostgresServer();
const aufPostgres = (name, arbeit) => test(name, { skip: ohneServer }, arbeit);

async function serverOhneRolle(t) {
  const frisch = await starteServer();
  t.after(() => frisch.stoppe());
  return frisch;
}

let server;
let hermes;
before(async () => {
  if (ohneServer) return;
  server = await starteServer();
  await legeAnmeldungAn(server, HERMES, "CREATEROLE");
  hermes = await mitZweiKunden(server, "hermes");
});
after(() => server?.stoppe());

aufPostgres("Hermes liest ohne eingestellten Kunden aus keiner Tabelle eine Zeile", async () => {
  assert.deepEqual(await mitVerbindung(hermes, kundenJeTabelle), jeTabelle([]));
});

aufPostgres("Hermes liest mit eingestelltem Kunden nur dessen Zeilen", async () => {
  const gelesen = await mitVerbindung(hermes, async (verbindung) => {
    await verbindung.query("SELECT set_config('app.current_tenant', 'kunde-a', false)");
    return kundenJeTabelle(verbindung);
  });
  assert.deepEqual(gelesen, jeTabelle(["kunde-a"]));
});

aufPostgres("Wechselt Hermes in die Systemrolle, liest es die Zeilen aller Kunden", async () => {
  assert.deepEqual(await alsSystemLeser(hermes, kundenJeTabelle), jeTabelle(["kunde-a", "kunde-b"]));
});

aufPostgres("Die Systemrolle liest nur die dreizehn freigegebenen Tabellen, den Stand der Telnyx-Kosten, die Gesamtkosten je Anruf, die Wochensummen ohne Kundenbezug, die Lebenszeichen der Server und Teile von Preisliste, Konten, Kundenmails und Mandanten", async () => {
  const { rows } = await mitVerbindung(hermes, (verbindung) =>
    verbindung.query("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'v', 'm', 'p') ORDER BY relname"),
  );
  const versuche = await Promise.all(rows.map(async ({ relname }) => ({ relname, ergebnis: await fehlerVon(hermes, `SELECT 1 FROM "${relname}" LIMIT 1`) })));
  assert.deepEqual(versuche.filter(({ ergebnis }) => ergebnis === "gelungen").map(({ relname }) => relname), [...TABELLEN, ...SICHTEN, SUMMEN_OHNE_KUNDEN, ...Object.keys(NUR_EINZELNE_SPALTEN)].toSorted());
});

for (const [tabelle, freigegeben] of Object.entries(NUR_EINZELNE_SPALTEN)) {
  aufPostgres(`Die Systemrolle liest in ${tabelle} nur ${freigegeben.join(", ")} und ändert dort nichts, jede andere Spalte, etwa E-Mail-Adresse, private Nummer oder Mailtext, bleibt ihr verschlossen`, async () => {
    const { rows } = await mitVerbindung(hermes, (verbindung) =>
      verbindung.query("SELECT column_name AS spalte FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY 1", [tabelle]),
    );
    const lesen = {};
    for (const { spalte } of rows) lesen[spalte] = await fehlerVon(hermes, `SELECT "${spalte}" FROM ${tabelle}`);
    const erwartet = Object.fromEntries(rows.map(({ spalte }) => [spalte, freigegeben.includes(spalte) ? "gelungen" : FEHLENDES_RECHT]));
    assert.deepEqual(lesen, erwartet, "Lesen je Spalte");
    const [spalte] = freigegeben;
    const schreiben = {
      INSERT: await fehlerVon(hermes, `INSERT INTO ${tabelle} (${spalte}) VALUES (NULL)`),
      UPDATE: await fehlerVon(hermes, `UPDATE ${tabelle} SET ${spalte} = NULL`),
      DELETE: await fehlerVon(hermes, `DELETE FROM ${tabelle}`),
    };
    assert.deepEqual(schreiben, { INSERT: FEHLENDES_RECHT, UPDATE: FEHLENDES_RECHT, DELETE: FEHLENDES_RECHT }, "Schreiben");
  });
}

aufPostgres("Die Systemrolle kann eine festgehaltene Wochensumme weder einfügen noch ändern oder löschen", async () => {
  const schreiben = {
    INSERT: await fehlerVon(hermes, `INSERT INTO ${SUMMEN_OHNE_KUNDEN} SELECT * FROM ${SUMMEN_OHNE_KUNDEN}`),
    UPDATE: await fehlerVon(hermes, `UPDATE ${SUMMEN_OHNE_KUNDEN} SET zaehler = 0`),
    DELETE: await fehlerVon(hermes, `DELETE FROM ${SUMMEN_OHNE_KUNDEN}`),
  };
  assert.deepEqual(schreiben, { INSERT: FEHLENDES_RECHT, UPDATE: FEHLENDES_RECHT, DELETE: FEHLENDES_RECHT });
});

aufPostgres("Die Systemrolle sieht, zu welchem Anruf und Kunden ein Transkript gehört, aber nicht, was gesprochen wurde", async () => {
  assert.equal(await fehlerVon(hermes, "SELECT call_id, tenant_id FROM transcript_segment"), "gelungen");
  assert.equal(await fehlerVon(hermes, "SELECT text FROM transcript_segment"), FEHLENDES_RECHT);
});

aufPostgres("Die Systemrolle kann nichts einfügen, ändern oder löschen, und die Daten bleiben, wie sie waren", async () => {
  const bestand = () =>
    alsVerwalter(server, async (verwaltung) => {
      const zeilen = {};
      for (const tabelle of TABELLEN) zeilen[tabelle] = (await verwaltung.query(`SELECT * FROM ${tabelle} ORDER BY tenant_id`)).rows;
      return zeilen;
    }, "hermes");
  const vorher = await bestand();
  const ergebnisse = {};
  for (const tabelle of TABELLEN) {
    ergebnisse[tabelle] = {
      INSERT: await fehlerVon(hermes, `INSERT INTO ${tabelle} SELECT * FROM ${tabelle}`),
      UPDATE: await fehlerVon(hermes, `UPDATE ${tabelle} SET tenant_id = tenant_id`),
      DELETE: await fehlerVon(hermes, `DELETE FROM ${tabelle}`),
    };
  }
  assert.deepEqual(ergebnisse, jeTabelle({ INSERT: FEHLENDES_RECHT, UPDATE: FEHLENDES_RECHT, DELETE: FEHLENDES_RECHT }));
  assert.deepEqual(await bestand(), vorher);
});

aufPostgres("Legen drei Datenbanken eines Servers die fehlende Rolle im selben Moment an, gelingen alle drei Migrationen, und jede liest danach als Systemrolle", async (t) => {
  const frisch = await serverOhneRolle(t);
  await legeAnmeldungAn(frisch, HERMES, "CREATEROLE");
  const adressen = await Promise.all(GLEICHZEITIG.map((datenbank) => legeDatenbankAn(frisch, datenbank)));
  await Promise.all(adressen.map((adresse) => starte(adresse, vorigerStand())));

  const laeufe = await imSelbenMoment(frisch, () => adressen.map((adresse) => starte(adresse)));

  assert.deepEqual(laeufe.map(({ reason }) => reason?.message ?? "gelungen"), ["gelungen", "gelungen", "gelungen"]);
  assert.deepEqual(await Promise.all(adressen.map((adresse) => fehlerVon(adresse, "SELECT 1 FROM call"))), ["gelungen", "gelungen", "gelungen"]);
});

aufPostgres("Schreibt Hermes während der Migration in eine der dreizehn Tabellen und liest danach die anderen, etwa eine Meldung zu einem Anruf, gelingen Schreiben und Migration", async () => {
  const adresse = await mitZweiKunden(server, "im_betrieb");
  const ergebnisse = {};
  for (const tabelle of TABELLEN) ergebnisse[tabelle] = await schreibeWaehrendDerMigration("im_betrieb", adresse, tabelle);
  assert.deepEqual(ergebnisse, jeTabelle({ hermesSchreibt: "gelungen", migration: "gelungen" }));
});

aufPostgres("Läuft die Migration auf derselben Datenbank noch einmal, gelingt sie, und die Systemrolle liest weiter alle Kunden", async () => {
  const adresse = await mitZweiKunden(server, "zweiter_lauf");
  await mitVerbindung(adresse, (verbindung) => verbindung.query("DELETE FROM schema_migrations"));

  await starte(adresse);

  assert.deepEqual(await alsSystemLeser(adresse, kundenJeTabelle), jeTabelle(["kunde-a", "kunde-b"]));
});

aufPostgres("Fehlt die Rolle und darf die Anmeldung keine anlegen, nennt der Fehler die Migrationsdatei, und die Migration bleibt offen", async (t) => {
  const frisch = await serverOhneRolle(t);
  const adresse = await ohneRollenrecht(frisch, "ohne_recht");
  await pruefeAbgelehnt(frisch, "ohne_recht", adresse);
});

aufPostgres("Hat ein Verwalter Rolle und Mitgliedschaft vorab angelegt, startet Hermes auch ohne das Recht, Rollen anzulegen", async () => {
  const adresse = await ohneRollenrecht(server, "vorbereitet");
  await alsVerwalter(server, (verwaltung) => gibSystemLeser(verwaltung, "vorbereitet"));

  await starte(adresse);

  assert.equal(await fehlerVon(adresse, "SELECT 1 FROM call"), "gelungen");
});

aufPostgres("Erbt die Anmeldung die Systemrolle, startet Hermes nicht, weil es sonst ohne Wechsel alle Kunden sähe", async () => {
  const adresse = await ohneRollenrecht(server, "erbt");
  await alsVerwalter(server, async (verwaltung) => {
    await gibSystemLeser(verwaltung, "erbt");
    await verwaltung.query(`GRANT ${SYSTEM_LESER} TO erbt WITH INHERIT TRUE`);
  });
  await pruefeAbgelehnt(server, "erbt", adresse);
});

aufPostgres("Der vorige Stand ohne diese Migration startet auf der neuen Datenbank und liest weiter nur den eingestellten Kunden", async () => {
  const adresse = await mitZweiKunden(server, "rueckweg");
  assert.notDeepEqual(await eingetragen(server, "rueckweg"), [], "die Datenbank ist auf dem neuen Stand");

  await starte(adresse, vorigerStand());

  const gelesen = await mitVerbindung(adresse, async (verbindung) => {
    await verbindung.query("SELECT set_config('app.current_tenant', 'kunde-b', false)");
    return kundenJeTabelle(verbindung);
  });
  assert.deepEqual(gelesen, jeTabelle(["kunde-b"]));
});
