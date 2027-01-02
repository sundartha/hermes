import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { startIdp, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TENANT_REJECT } from "../../src/kundenkonto/eingang.ts";
import { ablehnungsSchluessel, mandantSchluessel } from "../../src/mcp/mcp-rate-limit.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten } from "../helpers/test-uhr.js";

const GRENZE_JE_MINUTE = 3;
const GROSSER_KOERPER_BYTES = 150_000;
const STATISCHES_TOKEN = "t0p-secret";
const ERLAUBTER_ORIGIN = "https://agent.test";
const FREMDER_ORIGIN = "https://evil.example";

const HINWEIS_AUF_ANMELDEAUSKUNFT = 'resource_metadata="https://agent.test/.well-known/oauth-protected-resource"';

const INITIALISIEREN = { jsonrpc: "2.0", id: 1, method: "initialize" };

const MANDANTEN = ["erschoepft", "nachbar", "nach-muell", "grosser-koerper", "healthz", "ohne-origin", "mit-origin"];

const seed = () =>
  seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      ...MANDANTEN.map((name) => ({ id: `t-${name}`, status: "active", idpSubject: `sub-${name}` })),
    ],
  });

function anMcp(srv, { ip, token, origin, koerper = JSON.stringify(INITIALISIEREN) }) {
  return abrufMitFrist(`${srv.localUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Accept: "application/json, text/event-stream",
      "X-Forwarded-For": ip,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
    body: koerper,
  });
}

const perGet = (srv, pfad, ip) => abrufMitFrist(`${srv.localUrl}${pfad}`, { headers: { "X-Forwarded-For": ip } });

async function statusNacheinander(anfragen) {
  const status = [];
  for (const anfrage of anfragen) status.push((await anfrage()).status);
  return status;
}

const mal = (anzahl, anfrage) => Array.from({ length: anzahl }, () => anfrage);

const IP = "203.0.113.7";

for (const [fall, gepruefteSub, erwartet] of [
  ["geprüfte Identität", "sub-1", "sub:sub-1"],
  ["keine geprüfte Identität", null, "ip:203.0.113.7"],
  ["leere Identität", "", "ip:203.0.113.7"],
]) {
  test(`Abgelehnte Anfrage, ${fall}: gezählt wird unter ${erwartet}`, () => {
    assert.equal(ablehnungsSchluessel({ ip: IP }, gepruefteSub), erwartet);
  });
}

for (const [fall, auth, mandant, erwartet] of [
  ["angemeldet mit Mandant", { sub: "sub-1" }, "t-1", "tenant:t-1"],
  ["angemeldet ohne Mandant", { sub: "sub-1" }, TENANT_REJECT, "sub:sub-1"],
  ["angemeldet ohne Mandant und ohne Identität", {}, TENANT_REJECT, "ip:203.0.113.7"],
  ["nicht angemeldet", undefined, "t-1", "ip:203.0.113.7"],
]) {
  test(`Angenommene Anfrage, ${fall}: gezählt wird unter ${erwartet}`, () => {
    assert.equal(mandantSchluessel({ ip: IP, auth }, mandant), erwartet);
  });
}

const GET_AUFRUFE_JE_IP = [
  { pfad: "/healthz", ip: "203.0.113.19", erwartet: [200, 200, 200, 429] },
  { pfad: "/mcp", ip: "203.0.113.34", erwartet: [405, 405, 405, 429] },
];

describe("POST /mcp mit OAuth, drei Anfragen je Minute erlaubt", () => {
  let idp;
  let srv;
  before(async () => {
    idp = await startIdp();
    srv = await starteHermesAufTestdatenbank({
      env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, RATE_LIMIT_PER_MIN: String(GRENZE_JE_MINUTE) },
      seed: seed(),
    });
    await uhrAnhalten(srv);
  });
  after(async () => {
    await srv?.stop();
    await idp?.close();
  });

  const gueltig = (name) => idp.sign({ sub: `sub-${name}` });
  const falschSigniert = (sub) => idp.sign({ sub }, { key: idp.wrongKey });
  const abgelaufen = (sub) => idp.sign({ sub }, { exp: "-2m" });

  test("Die vierte Anfrage eines Kunden bekommt 429 mit Wartezeit, ein anderer Kunde an derselben IP arbeitet weiter", async () => {
    const ip = "203.0.113.11";
    const token = await gueltig("erschoepft");
    assert.deepEqual(await statusNacheinander(mal(3, () => anMcp(srv, { ip, token }))), [200, 200, 200]);
    const vierte = await anMcp(srv, { ip, token });
    assert.equal(vierte.status, 429);
    assert.match(vierte.headers.get("retry-after"), /^\d+$/);
    assert.equal((await anMcp(srv, { ip, token: await gueltig("nachbar") })).status, 200);
  });

  test("Wer mit falsch signierten Tokens rät, wird nach drei Versuchen gebremst, auch mit jedes Mal anderer Identität; ein gültiges Token derselben IP geht durch", async () => {
    const ip = "203.0.113.12";
    const versuche = ["geraten-1", "geraten-2", "geraten-3", "geraten-4"].map((sub) => async () => anMcp(srv, { ip, token: await falschSigniert(sub) }));
    assert.deepEqual(await statusNacheinander(versuche), [401, 401, 401, 429]);
    assert.equal((await anMcp(srv, { ip, token: await gueltig("nach-muell") })).status, 200);
  });

  test("Abgelaufene Tokens werden je Identität gebremst: Kollegen an derselben IP sperren sich nicht gegenseitig aus", async () => {
    const ip = "203.0.113.13";
    const mitAbgelaufenem = (sub) => async () => anMcp(srv, { ip, token: await abgelaufen(sub) });
    const vierKollegen = ["kollege-1", "kollege-2", "kollege-3", "kollege-4"].map(mitAbgelaufenem);
    assert.deepEqual(await statusNacheinander(vierKollegen), [401, 401, 401, 401]);
    assert.deepEqual(await statusNacheinander(mal(3, mitAbgelaufenem("kollege-1"))), [401, 401, 429]);
  });

  test("Verbinden sich viele neue Kunden über dieselbe IP, bekommt jeder 401 mit dem Hinweis auf die Anmeldeauskunft, auch über der Grenze", async () => {
    const ip = "203.0.113.16";
    const antworten = [];
    for (const anfrage of mal(5, () => anMcp(srv, { ip }))) antworten.push(await anfrage());
    assert.deepEqual(antworten.map(({ status }) => status), [401, 401, 401, 401, 401]);
    for (const { headers } of antworten) {
      const kopfzeile = headers.get("www-authenticate") ?? "";
      assert.ok(kopfzeile.includes(HINWEIS_AUF_ANMELDEAUSKUNFT), `WWW-Authenticate nennt ${HINWEIS_AUF_ANMELDEAUSKUNFT}, war: ${kopfzeile}`);
    }
  });

  test("Hat jemand mit falsch signierten Tokens die Grenze einer IP verbraucht, bekommt ein neuer Kunde ohne Token dort trotzdem 401", async () => {
    const ip = "203.0.113.32";
    assert.deepEqual(await statusNacheinander(mal(4, async () => anMcp(srv, { ip, token: await falschSigniert("rater") }))), [401, 401, 401, 429]);
    assert.equal((await anMcp(srv, { ip })).status, 401);
  });

  test("Anfragen ohne Token verbrauchen die Grenze für falsch signierte Tokens derselben IP nicht: erst das vierte falsche Token bekommt 429", async () => {
    const ip = "203.0.113.33";
    await statusNacheinander(mal(4, () => anMcp(srv, { ip })));
    assert.deepEqual(await statusNacheinander(mal(4, async () => anMcp(srv, { ip, token: await falschSigniert("rater") }))), [401, 401, 401, 429]);
  });

  test("Tokens ohne die nötige Berechtigung werden je Identität gebremst, nicht je IP", async () => {
    const ip = "203.0.113.24";
    const ohneBerechtigung = (sub) => async () => anMcp(srv, { ip, token: await idp.sign({ sub, scope: null }) });
    assert.deepEqual(await statusNacheinander(mal(3, ohneBerechtigung("ohne-scope-1"))), [403, 403, 403]);
    assert.deepEqual(await statusNacheinander(mal(3, ohneBerechtigung("ohne-scope-2"))), [403, 403, 403]);
    assert.equal((await ohneBerechtigung("ohne-scope-1")()).status, 429);
  });

  test("Anfragen von einer fremden Webseite werden nach drei Versuchen gebremst, gültige Tokens derselben IP gehen durch", async () => {
    const ip = "203.0.113.23";
    assert.deepEqual(await statusNacheinander(mal(3, () => anMcp(srv, { ip, origin: FREMDER_ORIGIN }))), [403, 403, 403]);
    const vierte = await anMcp(srv, { ip, origin: FREMDER_ORIGIN });
    assert.equal(vierte.status, 429);
    assert.match(vierte.headers.get("retry-after"), /^\d+$/);
    assert.equal((await anMcp(srv, { ip, token: await gueltig("ohne-origin") })).status, 200);
    assert.equal((await anMcp(srv, { ip, token: await gueltig("mit-origin"), origin: ERLAUBTER_ORIGIN })).status, 200);
  });

  const grosserKoerper = JSON.stringify({ ...INITIALISIEREN, params: { fuellstoff: "x".repeat(GROSSER_KOERPER_BYTES) } });

  test("Ohne gültige Anmeldung liest Hermes den Inhalt einer Anfrage nicht: zu großer und kaputter Inhalt bekommen 401", async () => {
    const ip = "203.0.113.17";
    const zuGross = await anMcp(srv, { ip, token: "token-ohne-gueltige-signatur", koerper: grosserKoerper });
    assert.equal(zuGross.status, 401);
    const kaputt = await anMcp(srv, { ip, koerper: "{kaputt" });
    assert.equal(kaputt.status, 401);
  });

  test("Mit gültiger Anmeldung bekommt ein zu großer Inhalt 413", async () => {
    const antwort = await anMcp(srv, { ip: "203.0.113.27", token: await gueltig("grosser-koerper"), koerper: grosserKoerper });
    assert.equal(antwort.status, 413);
  });

  test("Hat ein Kunde seine Anfragen an /mcp verbraucht, antwortet /healthz an derselben IP weiter", async () => {
    const ip = "203.0.113.18";
    const token = await gueltig("healthz");
    assert.deepEqual(await statusNacheinander(mal(4, () => anMcp(srv, { ip, token }))), [200, 200, 200, 429]);
    assert.equal((await perGet(srv, "/healthz", ip)).status, 200);
  });

  for (const { pfad, ip, erwartet } of GET_AUFRUFE_JE_IP) {
    test(`Der vierte GET-Aufruf von ${pfad} aus einer IP bekommt 429`, async () => {
      assert.deepEqual(await statusNacheinander(mal(4, () => perGet(srv, pfad, ip))), erwartet);
    });
  }
});

describe("POST /mcp mit festem Token, drei Anfragen je Minute erlaubt", () => {
  let srv;
  before(async () => {
    srv = await starteHermesAufTestdatenbank({
      env: { MCP_AUTH: "token", MCP_AUTH_TOKEN: STATISCHES_TOKEN, RATE_LIMIT_PER_MIN: String(GRENZE_JE_MINUTE) },
      seed: seed(),
    });
  });
  after(() => srv?.stop());

  const angenommen = ({ status }) => assert.ok(![401, 429].includes(status), `das richtige Token wird weder abgelehnt noch gebremst, war: ${status}`);

  test("Auch mit dem richtigen Token bekommt die vierte Anfrage einer IP 429", async () => {
    const ip = "203.0.113.20";
    const status = await statusNacheinander(mal(4, () => anMcp(srv, { ip, token: STATISCHES_TOKEN })));
    assert.deepEqual(status.map((einer) => einer === 429), [false, false, false, true], `erst die vierte Anfrage ist gebremst, war: ${status}`);
  });

  test("Nach drei falschen Tokens bekommt auch das richtige 429, damit niemand durch Raten erfährt, dass es stimmt; eine andere IP arbeitet weiter", async () => {
    const ip = "203.0.113.30";
    assert.deepEqual(await statusNacheinander(mal(2, () => anMcp(srv, { ip, token: "falsch" }))), [401, 401]);
    angenommen(await anMcp(srv, { ip, token: STATISCHES_TOKEN }));
    assert.equal((await anMcp(srv, { ip, token: "falsch" })).status, 401);
    const richtigGeraten = await anMcp(srv, { ip, token: STATISCHES_TOKEN });
    assert.equal(richtigGeraten.status, 429);
    assert.match(richtigGeraten.headers.get("retry-after"), /^\d+$/);
    assert.equal((await anMcp(srv, { ip, token: "wieder-falsch" })).status, 429);
    angenommen(await anMcp(srv, { ip: "203.0.113.31", token: STATISCHES_TOKEN }));
  });
});
