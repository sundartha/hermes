import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { MCP_AUDIENCE, mcpPost, readToolResult, startIdp, toolCall } from "../helpers.js";
import { mandantenAbruf, mitZweiHermesAufPostgres, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const HTTP_FOUND = 302;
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

const onboarden = (srv, cookie, koerper) =>
  abrufMitFrist(`${srv.localUrl}/api/onboard`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ country: "DE", ...koerper }),
  });

test("6a: meldet sich auf A eine neue Anmeldung mit der E-Mail eines bestehenden Kunden an, erreicht sie über B sofort diesen Kunden, per API und per MCP", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiInstanzen(t, async ({ a, b, idp }) => {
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
});

test("6b: zwei gleichzeitige Erst-Anmeldungen mit derselben E-Mail an A und B legen genau einen Kunden an, und beide Instanzen lösen beide Anmeldungen auf ihn auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiInstanzen(t, async ({ a, b, sql }) => {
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
});

test("6c: eine unbekannte Anmeldung bekommt auf jeder Instanz 403 bzw. die Aufforderung zur Anmeldung und nie den Betreiber", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiInstanzen(t, async ({ a, b, idp }) => {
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
});

test("6c: kann B die Zuordnung der Anmeldung nicht lesen, antwortet B 503 und gibt keine Daten heraus, per API und per MCP", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiInstanzen(t, async ({ b, idp, sql, db }) => {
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
});

test("6d: /api/onboard mit einer Anmeldung, die schon einem anderen Kunden zugeordnet ist, ergibt auf jeder Instanz sub_already_merged", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiInstanzen(t, async ({ a, b, sql }) => {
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
});
