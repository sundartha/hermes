import { test } from "node:test";
import assert from "node:assert/strict";
import { makeAccounts, makeWorkosManagement, reconcileOrphanAccounts } from "../../src/kundenkonto/eingang.ts";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { anbieterMitKaeufen, HTTP_STOERUNG } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

function fakeAccounts(rows) {
  const calls = { dropped: [], anchors: [] };
  return {
    calls,
    accountsForOrphanReconcile: async () => rows,
    dropAccount: async (sub) => {
      calls.dropped.push(sub);
      return true;
    },
    setIdpSubject: async (tenantId, sub) => {
      calls.anchors.push({ tenantId, sub });
      return true;
    },
  };
}

function fakeWorkos(livingSubs, failFor = null) {
  return {
    userExists: async (sub) => {
      if (sub === failFor) throw new Error("workos_management userExists HTTP 500");
      return livingSubs.includes(sub);
    },
  };
}

const quiet = { warn: () => {}, log: () => {} };

const EMAIL = "kunde@x";
const row = (tenantId, idpSubject, sub) => ({ tenantId, idpSubject, sub, email: EMAIL });

test("CL2: tote Zeile wird entfernt und der Anker auf die lebende Identitaet gezogen", async () => {
  const accounts = fakeAccounts([
    row("t_1", "alt", "alt"),
    row("t_1", "alt", "mittel"),
    row("t_1", "alt", "neu"),
  ]);
  const report = await reconcileOrphanAccounts({
    accounts,
    workos: fakeWorkos(["neu"]),
    apply: true,
    logger: quiet,
  });

  assert.deepEqual(accounts.calls.dropped.sort(), ["alt", "mittel"]);
  assert.deepEqual(accounts.calls.anchors, [{ tenantId: "t_1", sub: "neu" }]);
  assert.equal(report.alive.length, 1);
  assert.equal(report.keptLast.length, 0);
});

test("CL2: zwei LEBENDE Identitaeten derselben Adresse bleiben beide stehen", async () => {
  const accounts = fakeAccounts([row("t_1", "u1", "u1"), row("t_1", "u1", "u2")]);
  const report = await reconcileOrphanAccounts({
    accounts,
    workos: fakeWorkos(["u1", "u2"]),
    apply: true,
    logger: quiet,
  });

  assert.deepEqual(accounts.calls.dropped, [], "keine Loeschung");
  assert.deepEqual(accounts.calls.anchors, [], "der Anker zeigt auf eine lebende Zeile - kein Nachzug");
  assert.deepEqual(
    report.alive.map((entry) => entry.sub).sort(),
    ["u1", "u2"],
    "beide als lebend gemeldet",
  );
});

test("CL2: sind ALLE Identitaeten tot, bleibt die aelteste Zeile stehen (Tenant bleibt auffindbar)", async () => {
  const accounts = fakeAccounts([row("t_1", "alt", "alt"), row("t_1", "alt", "neu")]);
  const report = await reconcileOrphanAccounts({
    accounts,
    workos: fakeWorkos([]),
    apply: true,
    logger: quiet,
  });

  assert.deepEqual(accounts.calls.dropped, ["neu"], "nur die juengere tote Zeile faellt");
  assert.deepEqual(report.keptLast, [{ tenantId: "t_1", sub: "alt" }]);
  assert.deepEqual(accounts.calls.anchors, [], "der Anker zeigt auf die behaltene Zeile");
});

test("CL2: eine fehlgeschlagene Abfrage laesst den GANZEN Tenant unveraendert", async () => {
  const accounts = fakeAccounts([row("t_1", "alt", "alt"), row("t_1", "alt", "neu")]);
  const report = await reconcileOrphanAccounts({
    accounts,
    workos: fakeWorkos(["neu"], "alt"),
    apply: true,
    logger: quiet,
  });

  assert.deepEqual(accounts.calls.dropped, []);
  assert.deepEqual(accounts.calls.anchors, []);
  assert.deepEqual(report.errors, [{ tenantId: "t_1", reason: "lookup_failed" }]);
});

test("CL2: der Trockenlauf berichtet dasselbe, schreibt aber nichts", async () => {
  const accounts = fakeAccounts([row("t_1", "alt", "alt"), row("t_1", "alt", "neu")]);
  const report = await reconcileOrphanAccounts({
    accounts,
    workos: fakeWorkos(["neu"]),
    apply: false,
    logger: quiet,
  });

  assert.deepEqual(report.dropped, [{ tenantId: "t_1", sub: "alt" }], "der Befund steht im Report");
  assert.equal(report.anchors.length, 1);
  assert.deepEqual(accounts.calls.dropped, [], "aber keine Schreibung");
  assert.deepEqual(accounts.calls.anchors, []);
});

test("CL2: mehrere Tenants werden unabhaengig behandelt - ein Fehler reisst den Lauf nicht", async () => {
  const accounts = fakeAccounts([
    row("t_1", "a1", "a1"),
    row("t_1", "a1", "a2"),
    row("t_2", "b1", "b1"),
    row("t_2", "b1", "b2"),
  ]);
  const report = await reconcileOrphanAccounts({
    accounts,
    workos: fakeWorkos(["a2", "b2"], "b1"),
    apply: true,
    logger: quiet,
  });

  assert.deepEqual(accounts.calls.dropped, ["a1"], "t_1 wird geheilt");
  assert.deepEqual(accounts.calls.anchors, [{ tenantId: "t_1", sub: "a2" }]);
  assert.deepEqual(report.errors, [{ tenantId: "t_2", reason: "lookup_failed" }], "t_2 bleibt unangetastet");
});

const accountsEinTenant = {
  accountsForOrphanReconcile: async () => [{ tenantId: "t_1", idpSubject: "u1", sub: "u1", email: "kunde@x" }],
  dropAccount: async () => true,
  setIdpSubject: async () => true,
};

async function abgleichMitMessung(userExists) {
  return mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    const report = await reconcileOrphanAccounts({
      accounts: accountsEinTenant,
      workos: { userExists },
      apply: false,
      logger: quiet,
    });
    await telemetrie.spuele();
    return { report, punkte: zaehlerPunkte(exporte) };
  });
}

const punkt = (ergebnis) => [{ anbieter: "workos", vorgang: "nutzer-pruefen", ergebnis, wert: 1 }];

test("Orphan-Abgleich: lebender Nutzer zaehlt workos/nutzer-pruefen/ok", async () => {
  const { report, punkte } = await abgleichMitMessung(async () => true);
  assert.deepEqual(punkte, punkt("ok"));
  assert.equal(report.alive.length, 1);
});

test("Orphan-Abgleich: fehlender Nutzer zaehlt workos/nutzer-pruefen/ok", async () => {
  const { report, punkte } = await abgleichMitMessung(async () => false);
  assert.deepEqual(punkte, punkt("ok"));
  assert.equal(report.keptLast.length, 1);
});

test("Orphan-Abgleich: Fehler zaehlt ergebnis fehler und der Bericht meldet lookup_failed", async () => {
  const { report, punkte } = await abgleichMitMessung(async () => {
    throw new Error("HTTP 500");
  });
  assert.deepEqual(punkte, punkt("fehler"));
  assert.deepEqual(report.errors, [{ tenantId: "t_1", reason: "lookup_failed" }]);
  assert.equal(report.dropped.length, 0);
});

const WORKOS_SCHLUESSEL = "workos-schluessel-abgleich-erfunden";
const WORKOS_KONFIGURATION = { auth: { workosApiBase: "https://api.workos.test", workosManagementApiKey: WORKOS_SCHLUESSEL } };

async function abgleichAmNachbau() {
  const { store, db, runner } = await makePgTestStore();
  const anbieter = anbieterMitKaeufen({ workosSchluessel: WORKOS_SCHLUESSEL });
  const abgleichen = () =>
    reconcileOrphanAccounts({
      accounts: makeAccounts(runner),
      workos: makeWorkosManagement(WORKOS_KONFIGURATION, { _fetch: anbieter.fetchAttrappe }),
      apply: true,
      logger: quiet,
    });
  return { store, db, anbieter, abgleichen };
}

async function kundeOhneHinterlegteAnmeldung() {
  const { store, db, anbieter, abgleichen } = await abgleichAmNachbau();
  const lebend = anbieter.workos.anlegen({ email: "anna@kunde.example" }).id;
  await legeMandantAn(store, "t_anna", { idpSubject: null });
  await db.query(
    `INSERT INTO account (sub, email, tenant_id, created_at)
     VALUES ('user_geloescht', 'anna@kunde.example', 't_anna', '2026-01-01T00:00:00Z'),
            ($1, 'anna@kunde.example', 't_anna', '2026-02-01T00:00:00Z')`,
    [lebend],
  );
  const gespeichert = async () => {
    const konten = await db.query("SELECT sub FROM account WHERE tenant_id = 't_anna' ORDER BY created_at");
    const kunde = await db.query("SELECT idp_subject FROM tenant WHERE id = 't_anna'");
    return { konten: konten.rows.map(({ sub }) => sub), anmeldung: kunde.rows[0].idp_subject };
  };
  return { store, db, anbieter, lebend, abgleichen, gespeichert };
}

test("Orphan-Abgleich: Kennt WorkOS eine von zwei Anmeldungen eines Kunden nicht mehr, verschwindet nur deren Konto, und die andere wird beim Kunden hinterlegt, auch wenn dort noch keine stand", async () => {
  const { lebend, abgleichen, gespeichert } = await kundeOhneHinterlegteAnmeldung();

  const bericht = await abgleichen();

  assert.deepEqual(await gespeichert(), { konten: [lebend], anmeldung: lebend });
  assert.deepEqual(bericht, {
    apply: true,
    scanned: 1,
    dropped: [{ tenantId: "t_anna", sub: "user_geloescht" }],
    alive: [{ tenantId: "t_anna", sub: lebend }],
    keptLast: [],
    anchors: [{ tenantId: "t_anna", sub: lebend, previous: null }],
    errors: [],
  });
});

test("Orphan-Abgleich: Wird bei einem Kunden eine andere Anmeldung hinterlegt, behält ein anderer Kunde seine", async () => {
  const { store, db, abgleichen } = await kundeOhneHinterlegteAnmeldung();
  await legeMandantAn(store, "t_bernd", { idpSubject: "user_bernd" });

  await abgleichen();

  const { rows } = await db.query("SELECT idp_subject FROM tenant WHERE id = 't_bernd'");
  assert.deepEqual(rows, [{ idp_subject: "user_bernd" }]);
});

test("Orphan-Abgleich: Antwortet WorkOS mit einer Störung, bleiben alle Konten des Kunden stehen", async () => {
  const { anbieter, lebend, abgleichen, gespeichert } = await kundeOhneHinterlegteAnmeldung();
  anbieter.stoere(() => ({ status: HTTP_STOERUNG, koerper: { message: "Internal Server Error" } }));

  const bericht = await abgleichen();

  assert.deepEqual(await gespeichert(), { konten: ["user_geloescht", lebend], anmeldung: null });
  assert.deepEqual(bericht.errors, [{ tenantId: "t_anna", reason: "lookup_failed" }]);
});

test("Orphan-Abgleich: Ist bei einem Kunden mit nur einem Konto eine fremde Anmeldung hinterlegt, wird die seines Kontos hinterlegt", async () => {
  const { store, db, anbieter, abgleichen } = await abgleichAmNachbau();
  const { id: lebend } = anbieter.workos.anlegen({ email: "clara@kunde.example" });
  await legeMandantAn(store, "t_clara", { idpSubject: "user_von_frueher" });
  await db.query("INSERT INTO account (sub, email, tenant_id) VALUES ($1, 'clara@kunde.example', 't_clara')", [lebend]);

  await abgleichen();

  const { rows } = await db.query("SELECT idp_subject FROM tenant WHERE id = 't_clara'");
  assert.deepEqual(rows, [{ idp_subject: lebend }]);
});

test("Orphan-Abgleich: Kennt WorkOS keine Anmeldung eines Kunden mehr, bleibt sein ältestes Konto stehen", async () => {
  const { store, db, abgleichen } = await abgleichAmNachbau();
  await legeMandantAn(store, "t_dora", { idpSubject: "user_alt" });
  await db.query(
    `INSERT INTO account (sub, email, tenant_id, created_at)
     VALUES ('user_neu', 'dora@kunde.example', 't_dora', '2026-02-01T00:00:00Z'),
            ('user_alt', 'dora@kunde.example', 't_dora', '2026-01-01T00:00:00Z')`,
  );

  await abgleichen();

  const { rows } = await db.query("SELECT sub FROM account WHERE tenant_id = 't_dora'");
  assert.deepEqual(rows, [{ sub: "user_alt" }]);
});

test("Orphan-Abgleich: Ein Kunde mit einem Konto und passender Anmeldung steht nicht im Bericht", async () => {
  const { store, db, anbieter, abgleichen } = await abgleichAmNachbau();
  const { id: lebend } = anbieter.workos.anlegen({ email: "emil@kunde.example" });
  await legeMandantAn(store, "t_emil", { idpSubject: lebend });
  await db.query("INSERT INTO account (sub, email, tenant_id) VALUES ($1, 'emil@kunde.example', 't_emil')", [lebend]);

  const bericht = await abgleichen();

  assert.deepEqual(bericht, { apply: true, scanned: 0, dropped: [], alive: [], keptLast: [], anchors: [], errors: [] });
});
