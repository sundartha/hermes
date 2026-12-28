import assert from "node:assert/strict";

import { abrufMitFrist } from "./antwortfrist.mjs";
import request from "./testserver-anfrage.mjs";

const HTTP_WEITERLEITUNG = 302;
const SITZUNGS_COOKIE = "__Host-session";

const cookiePaare = (antwort) => (antwort.cookies ?? []).map((zeile) => zeile.split(";")[0]);

export async function meldeAnUeberNachbau(basis, email) {
  const start = await request("GET", `${basis}/auth/login`);
  const zumNachbau = new URL(start.location);
  zumNachbau.searchParams.set("login_hint", email);
  const vomNachbau = await abrufMitFrist(zumNachbau, { redirect: "manual" });
  await vomNachbau.arrayBuffer();
  const zurueck = new URL(vomNachbau.headers.get("location"));
  const antwort = await request("GET", `${basis}${zurueck.pathname}${zurueck.search}`, { cookie: cookiePaare(start).join("; ") });
  assert.equal(antwort.status, HTTP_WEITERLEITUNG, `die Anmeldung mit ${email} gelingt: ${antwort.body}`);
  return cookiePaare(antwort).find((paar) => paar.startsWith(`${SITZUNGS_COOKIE}=`));
}
