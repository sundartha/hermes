import { randomUUID } from "node:crypto";

import { antworteJson, findeInRouten, HTTP_ANGELEGT, HTTP_FEHLER, HTTP_OK, weg } from "./hilfe.mjs";

const VERSAND = weg("POST", "/v3/smtp/email");
const KONTO = weg("GET", "/v3/account");

const KONTODATEN = Object.freeze({
  organization_id: "ersatz",
  user_id: 1,
  enterprise: false,
  companyName: "Ersatz",
  email: "konto@brevo.ersatz.invalid",
  firstName: "Ersatz",
  lastName: "Konto",
  plan: [{ type: "free", credits: 300, creditsType: "sendLimit" }],
  relay: { enabled: false, data: { userName: "relay@brevo.ersatz.invalid", relay: "smtp.brevo.ersatz.invalid", port: 587 } },
});

const finde = findeInRouten([
  [VERSAND, (antwort) => antworteJson(antwort, HTTP_ANGELEGT, { messageId: `<${randomUUID()}@brevo.ersatz.invalid>` })],
  [KONTO, (antwort) => antworteJson(antwort, HTTP_OK, KONTODATEN)],
]);

export function erzeugeBrevo() {
  return {
    name: "brevo",
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { code: "bad_request", message: "Ersatz: erfundener Fehler" }),
    wege: [VERSAND, KONTO],
    behandle: ({ methode, pfad, antwort }) => finde(methode, pfad).ziel(antwort),
  };
}
