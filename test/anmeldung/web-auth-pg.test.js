import { test } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";
import { gleichzeitigZugestellt } from "../anrufe/gleichzeitig-zugestellt.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { applySchema, backfillAccountEmailCase } from "../../src/db/migrate.ts";
import { makeAccounts, makeSessions, newestAccountIfUnanimousEmail } from "../../src/kundenkonto/eingang.ts";

async function setup() {
  const db = await neueTestdatenbank();
  await applySchema({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) });
  const runner = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p) }) };
  return { db, accounts: makeAccounts(runner), sessions: makeSessions(runner) };
}

test("makeAccounts.upsertOnFirstLogin legt Tenant(suspended)+Account an, idempotent", async () => {
  const { db, accounts } = await setup();
  const r1 = await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
  assert.deepEqual(r1, { tenantId: "t_u1", status: "suspended", role: "member" });
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM account`)).rows[0].n, 1);
  assert.equal(
    (await db.query(`SELECT count(*)::int AS n FROM tenant WHERE id='t_u1'`)).rows[0].n,
    1,
  );
});

test("upsertOnFirstLogin setzt tenant.idp_subject=sub (Bruecke zu i9 resolveTenant, Identity-Dedup)", async () => {
  const { db, accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
  assert.equal(
    (await db.query(`SELECT idp_subject FROM tenant WHERE id='t_u1'`)).rows[0].idp_subject,
    "u1",
  );
  await accounts.setStatus("t_u1", "active");
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
  assert.equal(
    (await db.query(`SELECT status FROM tenant WHERE id='t_u1'`)).rows[0].status,
    "active",
  );
});

test("makeAccounts.resolve liefert tenantId/role/status/email", async () => {
  const { accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
  const r = await accounts.resolve("u1");
  assert.equal(r.tenantId, "t_u1");
  assert.equal(r.role, "member");
  assert.equal(r.status, "suspended");
  assert.equal(r.email, "u1@x");
  assert.equal(await accounts.resolve("ghost"), null);
});

test("accountByTenant: genau 1 -> {sub,email}; 0 -> null; >1 (mehrdeutig) -> null", async () => {
  const { db, accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
  assert.deepEqual(await accounts.accountByTenant("t_u1"), { sub: "u1", email: "u1@x" });
  assert.equal(await accounts.accountByTenant("t_ghost"), null);
  await accounts.upsertOnFirstLogin({ sub: "u2", email: "u2@x" });
  await db.query(`UPDATE account SET tenant_id = 't_u1' WHERE sub = 'u2'`);
  assert.equal(await accounts.accountByTenant("t_u1"), null);
});

test("newestAccountIfUnanimousEmail: [] -> null", () => {
  assert.equal(newestAccountIfUnanimousEmail([]), null);
});

test("newestAccountIfUnanimousEmail: eine Zeile -> sie selbst", () => {
  const rows = [{ sub: "u1", email: "u1@x" }];
  assert.deepEqual(newestAccountIfUnanimousEmail(rows), { sub: "u1", email: "u1@x" });
});

test("newestAccountIfUnanimousEmail: zwei Zeilen gleicher Email -> die erste (juengste)", () => {
  const rows = [
    { sub: "u2", email: "kunde@x" },
    { sub: "u1", email: "kunde@x" },
  ];
  assert.deepEqual(newestAccountIfUnanimousEmail(rows), { sub: "u2", email: "kunde@x" });
});

test("newestAccountIfUnanimousEmail: zwei Zeilen unterschiedlicher Email -> null", () => {
  const rows = [
    { sub: "u2", email: "u2@x" },
    { sub: "u1", email: "u1@x" },
  ];
  assert.equal(newestAccountIfUnanimousEmail(rows), null);
});

test("accountByTenant: zwei Zeilen gleicher Email auf demselben Tenant -> juengste (created_at) gewinnt", async () => {
  const { db, accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "kunde@x" });
  await accounts.upsertOnFirstLogin({ sub: "u2", email: "kunde@x" });
  await db.query(`UPDATE account SET tenant_id = 't_u1' WHERE sub = 'u2'`);
  await db.query(`UPDATE account SET created_at = $1 WHERE sub = $2`, ["2026-01-01T00:00:00Z", "u1"]);
  await db.query(`UPDATE account SET created_at = $1 WHERE sub = $2`, ["2026-01-02T00:00:00Z", "u2"]);
  assert.deepEqual(await accounts.accountByTenant("t_u1"), { sub: "u2", email: "kunde@x" });
});

test("makeAccounts.setStatus aktiviert; upsert liest aktuellen Status zurueck (nicht hartkodiert)", async () => {
  const { accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
  await accounts.setStatus("t_u1", "active");
  assert.equal((await accounts.resolve("u1")).status, "active");
  const again = await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
  assert.equal(again.status, "active");
});

for (const { fall, workosSessionId, gelesen } of [
  { fall: "mit der Kennung von WorkOS nennt sie beim Lesen", workosSessionId: "workos_sess_abc", gelesen: "workos_sess_abc" },
  { fall: "ohne Kennung von WorkOS (Dev-Login) nennt beim Lesen keine", workosSessionId: undefined, gelesen: null },
]) {
  test(`Eine Sitzung ${fall}`, async () => {
    const { accounts, sessions } = await setup();
    await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
    const { id } = await sessions.create({ sub: "u1", tenantId: "t_u1", ttlSeconds: 3600, workosSessionId });
    assert.equal((await sessions.get(id)).workosSessionId, gelesen);
  });
}

test("makeSessions.invalidateById setzt invalidated_at (Soft-Invalidierung)", async () => {
  const { accounts, sessions } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "u1@x" });
  const { id } = await sessions.create({ sub: "u1", tenantId: "t_u1", ttlSeconds: 3600 });
  await sessions.invalidateById(id);
  assert.notEqual((await sessions.get(id)).invalidated_at, null);
});

test("Phase tenant-prolif-a: zweiter verifizierter Login mit gleicher Email mergt auf denselben (aelteren) Tenant", async () => {
  const { db, accounts } = await setup();
  const r1 = await accounts.upsertOnFirstLogin({ sub: "u1", email: "shared@x" });
  const r2 = await accounts.upsertOnFirstLogin({ sub: "u2", email: "shared@x" });
  assert.equal(r1.tenantId, "t_u1");
  assert.equal(r2.tenantId, "t_u1");
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM tenant`)).rows[0].n, 1);
  assert.equal(
    (await db.query(`SELECT count(*)::int AS n FROM tenant WHERE id='t_u2'`)).rows[0].n,
    0,
  );
  assert.equal(
    (await db.query(`SELECT count(*)::int AS n FROM account WHERE email='shared@x'`)).rows[0].n,
    2,
  );
  assert.equal((await accounts.resolve("u1")).tenantId, "t_u1");
  assert.equal((await accounts.resolve("u2")).tenantId, "t_u1");
});

test("Phase tenant-prolif-a: neue verifizierte Email legt neuen Tenant an (Kein-Treffer, heutiges Verhalten)", async () => {
  const { db, accounts } = await setup();
  const r1 = await accounts.upsertOnFirstLogin({ sub: "u1", email: "a@x" });
  const r2 = await accounts.upsertOnFirstLogin({ sub: "u2", email: "b@x" });
  assert.equal(r1.tenantId, "t_u1");
  assert.equal(r2.tenantId, "t_u2");
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM tenant`)).rows[0].n, 2);
  assert.equal(
    (await db.query(`SELECT idp_subject FROM tenant WHERE id='t_u2'`)).rows[0].idp_subject,
    "u2",
  );
});

for (const [fall, email] of [["ohne E-Mail", null], ["mit leerer E-Mail", ""], ["mit einer E-Mail nur aus Leerzeichen", "   "]]) {
  test(`Eine erste Anmeldung ${fall} wird abgelehnt, es entsteht weder Kunde noch Konto`, async () => {
    const { db, accounts } = await setup();
    await assert.rejects(() => accounts.upsertOnFirstLogin({ sub: "u1", email }));
    assert.deepEqual((await db.query("SELECT id FROM tenant")).rows, []);
    assert.deepEqual((await db.query("SELECT sub FROM account")).rows, []);
  });
}

test("Scheitert das Anlegen des Kontos bei der ersten Anmeldung, bleibt kein Kunde zurueck", async (t) => {
  const { db, accounts } = await setup();
  const { meldung, beheben } = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "account", bei: "INSERT" });
  await assert.rejects(() => accounts.upsertOnFirstLogin({ sub: "u1", email: "a@x" }), { message: meldung });
  await beheben();
  assert.deepEqual((await db.query("SELECT id FROM tenant")).rows, []);
});

test("Review-Blocker Runde 1 (behaviorAsIntended): Rueckgabe-tenantId nach Repeat-Login MUSS accounts.resolve() (Autorisierung) entsprechen, auch bei Alt-Duplikat", async () => {
  const { db, accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "shared@x" });
  await accounts.upsertOnFirstLogin({ sub: "u2", email: "other@x" });
  await db.query(`UPDATE account SET email = 'shared@x' WHERE sub = 'u2'`);

  const repeat = await accounts.upsertOnFirstLogin({ sub: "u2", email: "shared@x" });
  const authz = await accounts.resolve("u2");

  assert.equal(
    repeat.tenantId,
    authz.tenantId,
    "Rueckgabe von upsertOnFirstLogin muss der Autorisierungsquelle (accounts.resolve) entsprechen",
  );
  assert.equal(repeat.tenantId, "t_u2", "Repeat-Login kippt die bestehende Tenant-Bindung NICHT");
});

test("Melden sich zwei Personen mit derselben E-Mail im selben Moment zum ersten Mal an, entsteht genau ein Kunde mit beiden Anmeldungen (P16/G26)", { timeout: 60_000 }, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const verbindungen = [await db.verbinden(), await db.verbinden()];
  await applySchema({ query: (text, werte) => verbindungen[0].query(text, werte), exec: (sql) => verbindungen[0].query(sql) });
  const [erste, zweite] = verbindungen.map((verbindung) => makeAccounts({ withClient: (arbeit) => arbeit(verbindung) }));

  await gleichzeitigZugestellt(t, { adresse: db.adresse, sperre: "LOCK TABLE account IN EXCLUSIVE MODE" }, [
    () => erste.upsertOnFirstLogin({ sub: "u1", email: "shared@x" }),
    () => zweite.upsertOnFirstLogin({ sub: "u2", email: "shared@x" }),
  ]);

  const { rows } = await verbindungen[0].query("SELECT t.id, a.sub FROM tenant t LEFT JOIN account a ON a.tenant_id = t.id ORDER BY t.id, a.sub");
  assert.deepEqual(rows, [{ id: "t_u1", sub: "u1" }, { id: "t_u1", sub: "u2" }]);
});

test("Review-Blocker Runde 2 (G26): case-abweichende Schreibweise derselben Email dedupt trotzdem auf denselben (aeltesten) Tenant", async () => {
  const { db, accounts } = await setup();
  const r1 = await accounts.upsertOnFirstLogin({ sub: "u1", email: "Shared@Example.com" });
  const r2 = await accounts.upsertOnFirstLogin({ sub: "u2", email: "shared@example.com" });
  assert.equal(r1.tenantId, "t_u1");
  assert.equal(r2.tenantId, "t_u1", "Gross-/Kleinschreibung darf nicht als andere Email zaehlen");
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM tenant`)).rows[0].n, 1);
  assert.equal((await accounts.resolve("u2")).tenantId, "t_u1");
});

test("Review-Blocker Runde 2 (G26): account.email wird trim+lowercase persistiert (Speicherform = Vergleichsform)", async () => {
  const { db, accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "  User@X.De  " });
  const row = await db.query(`SELECT email FROM account WHERE sub = 'u1'`);
  assert.equal(row.rows[0].email, "user@x.de");
});

test("Review-Blocker Runde 2 (G26): backfillAccountEmailCase normalisiert Bestandszeilen idempotent (Migrations-Backfill)", async () => {
  const db = await neueTestdatenbank();
  await applySchema({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) });
  await db.query(`INSERT INTO tenant (id, status) VALUES ('t_legacy', 'suspended')`);
  await db.query(
    `INSERT INTO account (sub, tenant_id, email, role) VALUES ('legacy', 't_legacy', 'Legacy@X.De', 'member')`,
  );
  const migrateDb = { query: (t, p) => db.query(t, p) };
  await backfillAccountEmailCase(migrateDb);
  const legacyRows = await db.query(`SELECT email FROM account WHERE sub = 'legacy'`);
  assert.equal(legacyRows.rows[0].email, "legacy@x.de");
  await backfillAccountEmailCase(migrateDb);
  const legacyRowsAgain = await db.query(`SELECT email FROM account WHERE sub = 'legacy'`);
  assert.equal(legacyRowsAgain.rows[0].email, "legacy@x.de");
});

test("Review-Blocker Runde 3 (G3/S1): aeltester Alt-Account ist closed -> neuer Tenant statt Merge-Falle", async () => {
  const { db, accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "shared@x" });
  await db.query(`UPDATE tenant SET status = 'closed' WHERE id = 't_u1'`);

  const r2 = await accounts.upsertOnFirstLogin({ sub: "u2", email: "shared@x" });
  assert.equal(r2.tenantId, "t_u2", "closed-Tenant darf kein Merge-Ziel sein");
  assert.equal(r2.status, "suspended", "frischer Tenant startet suspended, nicht closed");
  assert.equal((await accounts.resolve("u2")).tenantId, "t_u2");
  assert.equal(
    (await db.query(`SELECT idp_subject FROM tenant WHERE id='t_u2'`)).rows[0].idp_subject,
    "u2",
  );
});

test("Review-Blocker Runde 3 (G3/S1): closed-Alt-Account wird uebersprungen, juengerer nicht-closed Alt-Account bleibt Merge-Ziel", async () => {
  const { db, accounts } = await setup();
  await accounts.upsertOnFirstLogin({ sub: "u1", email: "shared@x" });
  await accounts.upsertOnFirstLogin({ sub: "u2", email: "other@x" });
  await db.query(`UPDATE account SET email = 'shared@x' WHERE sub = 'u2'`);
  await db.query(`UPDATE tenant SET status = 'closed' WHERE id = 't_u1'`);

  const r3 = await accounts.upsertOnFirstLogin({ sub: "u3", email: "shared@x" });
  assert.equal(
    r3.tenantId,
    "t_u2",
    "Dedup muss den aeltesten NICHT-closed Alt-Account treffen, nicht den closed und nicht neu anlegen",
  );
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM tenant`)).rows[0].n, 2);
});

test("Gibt es zu einer E-Mail zwei offene Kunden, landet eine neue Anmeldung beim älteren, auch wenn sie die E-Mail anders schreibt", async () => {
  const { db, accounts } = await setup();
  await db.query("INSERT INTO tenant (id, status) VALUES ('t_neuer', 'active'), ('t_aelter', 'active')");
  await db.query(
    `INSERT INTO account (sub, tenant_id, email, role, created_at)
     VALUES ('neuer', 't_neuer', 'shared@x', 'member', '2026-02-01T00:00:00Z'),
            ('aelter', 't_aelter', 'shared@x', 'member', '2026-01-01T00:00:00Z')`,
  );

  const angemeldet = await accounts.upsertOnFirstLogin({ sub: "dritte", email: " Shared@X " });

  assert.deepEqual(angemeldet, { tenantId: "t_aelter", status: "active", role: "member" });
});
