import { test } from "node:test";
import assert from "node:assert/strict";
import { chatgptEgressStand, isChatGptEgressIp } from "../../src/ui/registry.ts";

const RANGES = chatgptEgressStand();

const [firstPrefix, secondPrefix] = RANGES.prefixes;
const firstIp = firstPrefix.ipv4Prefix.split("/")[0];
const secondIp = secondPrefix.ipv4Prefix.split("/")[0];

const SUBNET23_NET = "199.47.142.0";
const SUBNET23_LAST = "199.47.143.255";
const SUBNET23_BELOW = "199.47.141.255";
const SUBNET23_ABOVE = "199.47.144.0";

test("Treffer: zwei unterschiedliche echte Eintraege aus der Liste sind true", () => {
  assert.equal(isChatGptEgressIp(firstIp), true, firstIp);
  assert.equal(isChatGptEgressIp(secondIp), true, secondIp);
});

test("Treffer: IPv4-gemapptes IPv6-Literal (Express req.ip-Form) matcht dieselbe Regel", () => {
  assert.equal(isChatGptEgressIp(`::ffff:${firstIp}`), true);
});

test("Grenzfall Subnetz (199.47.142.0/23): Netz-Adresse und letzte Adresse drin, je ein Schritt aussen raus", () => {
  assert.ok(
    RANGES.prefixes.some((prefix) => prefix.ipv4Prefix === "199.47.142.0/23"),
    "Positiv-Kontrolle: das erwartete Subnetz steht wirklich in der Liste",
  );
  assert.equal(isChatGptEgressIp(SUBNET23_NET), true, SUBNET23_NET);
  assert.equal(isChatGptEgressIp(SUBNET23_LAST), true, SUBNET23_LAST);
  assert.equal(isChatGptEgressIp(SUBNET23_BELOW), false, SUBNET23_BELOW);
  assert.equal(isChatGptEgressIp(SUBNET23_ABOVE), false, SUBNET23_ABOVE);
});

test("Kein Treffer: bekannte oeffentliche IPv4/IPv6-Adressen ausserhalb der Liste", () => {
  assert.equal(isChatGptEgressIp("8.8.8.8"), false);
  assert.equal(isChatGptEgressIp("::ffff:8.8.8.8"), false, "gemappt, aber nicht gelistet");
  assert.equal(isChatGptEgressIp("2001:4860:4860::8888"), false, "echte IPv6, nicht gelistet");
});

const NICHT_STRING_ZAHL = 12345;

test("fail-closed: Muell/fehlende Eingabe liefert false, nie true und nie throw", () => {
  const muell = [
    null,
    undefined,
    "",
    "   ",
    "not-an-ip",
    "999.999.999.999",
    "::1::2",
    NICHT_STRING_ZAHL,
    {},
    [],
  ];
  for (const wert of muell) {
    assert.equal(isChatGptEgressIp(wert), false, `Eingabe: ${JSON.stringify(wert)}`);
  }
});

test("Egress-Liste traegt ein lesbares Abrufdatum", () => {
  assert.match(RANGES.fetchedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!Number.isNaN(Date.parse(RANGES.fetchedAt)), `_fetchedAt unlesbar: ${RANGES.fetchedAt}`);
});
