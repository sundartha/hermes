import assert from "node:assert/strict";

const HERMES = "https://hermes.invalid";

export const ZIEL = Object.freeze({
  FERTIG: "/app/nummer?sub=ok",
  GLEICH: "/app/nummer?sub=pending",
  FEHLGESCHLAGEN: "/app/bezahlen?sub=failed",
  KONTO_VORHANDEN: "/app/bezahlen?sub=account_exists",
  ANMELDEN: "/auth/login",
});

function zerlegt(adresse) {
  const { origin, pathname, searchParams, hash } = new URL(adresse, HERMES);
  return { seite: `${origin}${pathname}`, angaben: [...searchParams].sort(([a], [b]) => a.localeCompare(b)), hash };
}

export const mitTarif = (ziel, tarif) => (tarif ? `${ziel}&tarif=${tarif}` : ziel);

export function fuehrtAuf(location, ziel, grund) {
  assert.ok(location, `${grund}: die Antwort nennt keine Adresse`);
  assert.deepEqual(zerlegt(location), zerlegt(ziel), `${grund}, Adresse: ${location}`);
}
