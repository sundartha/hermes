import assert from "node:assert/strict";

import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { aufbau, mitServer } from "./ausgehende-sperren.js";

const PREISUEBERSICHT = "https://sundartha.com/#preise";
const ABO_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2, stripe_customer_id = $3, stripe_subscription_id = $4 WHERE id = $1";

const STRIPE_KUNDE = "cus_tarif_fehlt";
const STRIPE_ABO = "sub_tarif_fehlt";

export const NIE_GEKAUFT = { nr: null, tenant: { status: "suspended", kycLevel: undefined } };
export const GESPERRT = { tenant: { status: "suspended", ...kontingentSaat() } };
export const KASSE_GEOEFFNET = { kunde: STRIPE_KUNDE };
export const NOCH_NICHT_ABGEGLICHEN = { kunde: STRIPE_KUNDE, abo: STRIPE_ABO };
export const BEENDET = { zustand: "beendet", kunde: STRIPE_KUNDE, abo: STRIPE_ABO };
export const LAUFEND = { zustand: "aktiv", kunde: STRIPE_KUNDE, abo: STRIPE_ABO };
export const ZAHLUNG_OFFEN = { zustand: "zahlung_offen", kunde: STRIPE_KUNDE, abo: STRIPE_ABO };

export async function mitKonten({ idp, konten, env = {} }, lauf) {
  const seed = aufbau(
    konten.map(({ name, konto }) => ({ name, ...konto })),
    { profile: Object.fromEntries(konten.map(({ name, profil }) => [name, profil])) },
  );
  await mitServer({ seed, env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, ...env } }, async (srv) => {
    for (const { name, stripe } of konten.filter((konto) => konto.stripe))
      await srv.sql(ABO_SETZEN_SQL, [`t-${name}`, stripe.zustand ?? null, stripe.kunde, stripe.abo ?? null]);
    await lauf(srv);
  });
}

export async function werkzeugAls({ idp, srv, name }, aufruf, angaben) {
  const token = await idp.sign({ sub: `sub-${name}` });
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall(aufruf, angaben)));
}

export function nenntTarifMitPreisuebersicht(text, fall) {
  const links = text.match(/https?:\/\/[^\s"\\]+/g) ?? [];
  assert.deepEqual(links, [PREISUEBERSICHT], `${fall}: der Hinweis verlinkt genau die Preisübersicht, ohne Satzzeichen an der Adresse: ${text}`);
  assert.match(text, /\bplan\b/i, `${fall}: der Hinweis sagt, dass ein Tarif fehlt: ${text}`);
  assert.match(text, /\b(?:needs?|requires?|required)\b/i, `${fall}: der Hinweis sagt, dass es dafür einen Tarif braucht: ${text}`);
  assert.doesNotMatch(text, /verif/i, `${fall}: der Hinweis verlangt keine Verifizierung: ${text}`);
  assert.doesNotMatch(text, /[€$]|\bEUR\b|\b(?:Starter|Business|Pro)\b/, `${fall}: der Hinweis nennt keine Preise und keine Tarifnamen: ${text}`);
}
