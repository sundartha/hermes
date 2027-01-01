import assert from "node:assert/strict";
import { before, test } from "node:test";

import { BOOTSTRAP_TENANT_ID, tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { gemeinsamerStart } from "../gemeinsam/gemeinsamer-start.js";
import { MCP_AUDIENCE, mcpPost, readToolResult, startIdp, toolCall } from "../helpers.js";
import { mandantenAbruf, mitZweiHermesAufPostgres } from "../anrufe/hermes-mit-postgres.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
const HTTP_UNAVAILABLE = 503;
const EXPORT = "/api/tenant-data/export";
const BETREIBER = { sub: "sub-betreiber-anmeldung", email: "betreiber@anmeldung.invalid", sitzung: "sitzung-betreiber-anmeldung" };
const REAUTH = "mcp/www_authenticate";

const umgebung = (idp) => ({
  MULTI_TENANT: "true",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  DEV_LOGIN_ENABLED: "true",
  WORKOS_API_BASE: "https://workos.anmeldung.invalid",
  ADMIN_EMAILS: BETREIBER.email,
  MCP_AUTH: "oauth",
  OAUTH_ISSUER_URL: idp.issuer,
  PUBLIC_URL: new URL(MCP_AUDIENCE).origin,
});

async function mitZweiInstanzen(t, lauf) {
  const idp = await startIdp();
  try {
    await mitZweiHermesAufPostgres(t, { env: umgebung(idp) }, (hermes) => lauf({ ...hermes, idp }));
  } finally {
    await idp.close();
  }
}

let paar;
before(async (t) => {
  paar = await gemeinsamerStart(t, mitZweiInstanzen);
}, { timeout: ZEITGRENZE_MS });

async function anmelden(srv, { sub, email }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/auth/dev-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sub, email }),
    redirect: "manual",
  });
  assert.equal(antwort.status, HTTP_FOUND, `Anmeldung von ${sub} gelingt: ${await antwort.text()}`);
}

async function exportFuer(srv, sub) {
  const antwort = await mandantenAbruf(srv, sub).hole(EXPORT);
  return { status: antwort.status, koerper: await antwort.json().catch(() => null) };
}

async function mcpWerkzeugFuer(srv, idp, sub) {
  const token = await idp.sign({ sub, email: `${sub}@anmeldung.invalid` });
  return mcpPost(`${srv.localUrl}/mcp`, token, toolCall("list_calls", { language: "de" }));
}

async function betreiberCookie(sql) {
  await sql("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'admin')", [
    BETREIBER.sub,
    BOOTSTRAP_TENANT_ID,
    BETREIBER.email,
  ]);
  await sql("INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')", [
    BETREIBER.sitzung,
    BETREIBER.sub,
    BOOTSTRAP_TENANT_ID,
  ]);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(BETREIBER.sitzung, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function kaufOhneBestaetigung(sql, name) {
  const kauf = { sub: `sub-${name}`, kunde: `t_${name}`, sitzung: `sitzung-${name}` };
  await sql("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [kauf.kunde]);
  await sql("INSERT INTO account (sub, tenant_id, email, role, kauf_unbestaetigt) VALUES ($1, $2, $3, 'member', true)", [
    kauf.sub,
    kauf.kunde,
    `${name}@anmeldung.invalid`,
  ]);
  await sql("INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')", [
    kauf.sitzung,
    kauf.sub,
    kauf.kunde,
  ]);
  return kauf;
}

async function portalStatus(srv, sitzung) {
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sitzung, WEB_SITZUNGS_GEHEIMNIS))}`;
  return (await abrufMitFrist(`${srv.localUrl}/api/portal/state`, { headers: { cookie } })).status;
}

const onboarden = (srv, cookie, koerper) =>
  abrufMitFrist(`${srv.localUrl}/api/onboard`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ country: "DE", ...koerper }),
  });

test("6a: meldet sich auf A eine neue Anmeldung mit der E-Mail eines bestehenden Kunden an, erreicht sie über B sofort diesen Kunden, per API und per MCP", { timeout: ZEITGRENZE_MS }, async () => {
  const { a, b, idp } = paar;
  const email = "kundin-6a@anmeldung.invalid";
  await anmelden(a, { sub: "sub-6a-erst", email });
  await anmelden(a, { sub: "sub-6a-zweit", email });
  const kunde = tenantIdForSubject("sub-6a-erst");

  const ueberApi = await exportFuer(b, "sub-6a-zweit");
  assert.equal(ueberApi.status, HTTP_OK, `B kennt die neue Anmeldung nicht: ${JSON.stringify(ueberApi.koerper)}`);
  assert.equal(ueberApi.koerper.tenantId, kunde, "die neue Anmeldung landet bei dem Kunden mit derselben E-Mail");

  const ueberMcp = await mcpWerkzeugFuer(b, idp, "sub-6a-zweit");
  assert.equal(ueberMcp.status, HTTP_OK);
  const ergebnis = await readToolResult(ueberMcp);
  assert.equal(ergebnis._meta?.[REAUTH], undefined, `MCP auf B verlangt eine neue Anmeldung statt den Kunden zu bedienen: ${JSON.stringify(ergebnis)}`);
});

test("6b: zwei gleichzeitige Erst-Anmeldungen mit derselben E-Mail an A und B legen genau einen Kunden an, und beide Instanzen lösen beide Anmeldungen auf ihn auf", { timeout: ZEITGRENZE_MS }, async () => {
  const { a, b, sql } = paar;
  const email = "kundin-6b@anmeldung.invalid";
  const subs = ["sub-6b-a", "sub-6b-b"];
  await Promise.all([anmelden(a, { sub: subs[0], email }), anmelden(b, { sub: subs[1], email })]);

  const kunden = await sql("SELECT id FROM tenant WHERE id = ANY($1)", [subs.map(tenantIdForSubject)]);
  assert.equal(kunden.rows.length, 1, "genau ein neuer Kunde");
  const kunde = kunden.rows[0].id;
  const konten = await sql("SELECT sub, tenant_id FROM account WHERE sub = ANY($1) ORDER BY sub", [subs]);
  assert.deepEqual(
    konten.rows.map((zeile) => ({ ...zeile })),
    subs.map((sub) => ({ sub, tenant_id: kunde })),
    "zwei Anmeldungen, beide beim selben Kunden",
  );

  for (const [name, srv] of [["A", a], ["B", b]]) {
    for (const sub of subs) {
      const { status, koerper } = await exportFuer(srv, sub);
      assert.equal(status, HTTP_OK, `${name} löst ${sub} nicht auf: ${JSON.stringify(koerper)}`);
      assert.equal(koerper.tenantId, kunde, `${name} löst ${sub} auf den gemeinsamen Kunden auf`);
    }
  }
});

test("6c: eine unbekannte Anmeldung bekommt auf jeder Instanz 403 bzw. die Aufforderung zur Anmeldung und nie den Betreiber", { timeout: ZEITGRENZE_MS }, async () => {
  const { a, b, idp } = paar;
  for (const [name, srv] of [["A", a], ["B", b]]) {
    const { status, koerper } = await exportFuer(srv, "sub-6c-unbekannt");
    assert.equal(status, HTTP_FORBIDDEN, `${name}: ${JSON.stringify(koerper)}`);
    assert.deepEqual(koerper, { error: "no_tenant_linked" });

    const ueberMcp = await mcpWerkzeugFuer(srv, idp, "sub-6c-unbekannt");
    const ergebnis = await readToolResult(ueberMcp);
    assert.equal(ergebnis.isError, true, `${name}: MCP bedient eine unbekannte Anmeldung`);
    assert.ok(ergebnis._meta?.[REAUTH], `${name}: MCP fordert zur Anmeldung auf`);
  }
});

test("6c: kann B die Zuordnung der Anmeldung nicht lesen, antwortet B 503 und gibt keine Daten heraus, per API und per MCP", { timeout: ZEITGRENZE_MS }, async () => {
  const { b, idp, sql, db } = paar;
  await anmelden(b, { sub: "sub-6c-lesefehler", email: "kundin-6c@anmeldung.invalid" });
  assert.equal((await exportFuer(b, "sub-6c-lesefehler")).status, HTTP_OK, "Testaufbau: ohne Lesefehler kommt die Kundin an ihre Daten");
  const vorher = await readToolResult(await mcpWerkzeugFuer(b, idp, "sub-6c-lesefehler"));
  assert.equal(vorher._meta?.[REAUTH], undefined, `Testaufbau: ohne Lesefehler bedient MCP die Kundin: ${JSON.stringify(vorher)}`);

  await sql(`REVOKE SELECT ON account FROM ${db.rolle}`);
  try {
    const ueberApi = await exportFuer(b, "sub-6c-lesefehler");
    assert.equal(ueberApi.status, HTTP_UNAVAILABLE, `ohne lesbare Zuordnung kein Zugriff: ${JSON.stringify(ueberApi.koerper)}`);
    assert.deepEqual(ueberApi.koerper, { error: "tenant_lookup_failed" }, "die Antwort nennt nur die Kennung tenant_lookup_failed, keine Kundendaten");

    const ueberMcp = await mcpWerkzeugFuer(b, idp, "sub-6c-lesefehler");
    assert.equal(ueberMcp.status, HTTP_UNAVAILABLE, `MCP ohne lesbare Zuordnung: ${await ueberMcp.text()}`);
  } finally {
    await sql(`GRANT SELECT ON account TO ${db.rolle}`);
  }
});

test("6d: /api/onboard mit einer Anmeldung, die schon einem anderen Kunden zugeordnet ist, ergibt auf jeder Instanz sub_already_merged", { timeout: ZEITGRENZE_MS }, async () => {
  const { a, b, sql } = paar;
  const email = "kundin-6d@anmeldung.invalid";
  await anmelden(a, { sub: "sub-6d-erst", email });
  await anmelden(a, { sub: "sub-6d-zweit", email });
  const cookie = await betreiberCookie(sql);

  for (const [name, srv] of [["A", a], ["B", b]]) {
    const antwort = await onboarden(srv, cookie, { idpSubject: "sub-6d-zweit" });
    const koerper = await antwort.text();
    assert.equal(antwort.status, HTTP_CONFLICT, `${name}: ${koerper}`);
    assert.deepEqual(JSON.parse(koerper), { error: "sub_already_merged" });
  }
  const angelegt = await sql("SELECT id FROM tenant WHERE id = $1", [tenantIdForSubject("sub-6d-zweit")]);
  assert.equal(angelegt.rows.length, 0, "für die schon zugeordnete Anmeldung entsteht kein zweiter Kunde");
});

test("Ruft der Käufer /mcp mit gültigem Token auf, endet die Sitzung, die nur aus dem Kauf stammt", { timeout: ZEITGRENZE_MS }, async () => {
  const { a, idp, sql } = paar;
  const { sub, sitzung } = await kaufOhneBestaetigung(sql, "kauf-mit-token");
  assert.equal(await portalStatus(a, sitzung), HTTP_OK, "Ausgangslage: die Sitzung aus dem Kauf gilt");

  assert.equal((await mcpWerkzeugFuer(a, idp, sub)).status, HTTP_OK);

  assert.equal(await portalStatus(a, sitzung), HTTP_UNAUTHORIZED, "wer nur bezahlt hat, liest nach der geprüften Anmeldung nicht mehr mit");
});

test("Lassen sich die Sitzungen aus dem Kauf gerade nicht beenden, bekommt der Käufer 503, und sein nächster Aufruf mit gültigem Token beendet sie", { timeout: ZEITGRENZE_MS }, async () => {
  const { a, idp, sql, db } = paar;
  const { sub, sitzung } = await kaufOhneBestaetigung(sql, "kauf-sitzung-gesperrt");
  await sql(`REVOKE UPDATE ON session FROM ${db.rolle}`);
  try {
    assert.equal((await mcpWerkzeugFuer(a, idp, sub)).status, HTTP_UNAVAILABLE, "Ausgangslage: die Sitzungen lassen sich nicht beenden");
  } finally {
    await sql(`GRANT UPDATE ON session TO ${db.rolle}`);
  }

  assert.equal((await mcpWerkzeugFuer(a, idp, sub)).status, HTTP_OK);

  assert.equal(await portalStatus(a, sitzung), HTTP_UNAUTHORIZED, "ein halb bestätigter Kauf ließe die Sitzung aus dem Kauf für immer offen");
});

test("Nennt nur ein interner Aufruf die Kennung des Käufers, ohne geprüftes Token, gilt die Sitzung aus dem Kauf weiter", { timeout: ZEITGRENZE_MS }, async () => {
  const { a, sql } = paar;
  const { sub, kunde, sitzung } = await kaufOhneBestaetigung(sql, "kauf-ohne-token");

  const { status, koerper } = await exportFuer(a, sub);

  assert.deepEqual({ status, kunde: koerper.tenantId }, { status: HTTP_OK, kunde }, "der interne Aufruf findet den Kunden");
  assert.equal(await portalStatus(a, sitzung), HTTP_OK, "nur ein geprüftes Token bestätigt den Kauf");
});
