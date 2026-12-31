import { randomUUID } from "node:crypto";

import { aboWieStripe, expandZuTief } from "../gemeinsam/stripe-kaufrechnung.js";

const HTTP_OK = 200;
const HTTP_ANGELEGT = 201;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_NICHT_DA = 404;
export const HTTP_STOERUNG = 500;
const PERIODENBEGINN = 1767225600;
const PERIODENENDE = 1893456000;

const WORKOS_NUTZER = "/user_management/users";
const WORKOS_ANMELDUNG = "/user_management/authenticate";
const NACH_KENNUNG_DES_KAUFS = /^\/user_management\/users\/external_id\/([^/]+)$/;
const EINZELNER_NUTZER = /^\/user_management\/users\/([^/]+)$/;
const STRIPE_SITZUNGEN = "/v1/checkout/sessions";
const EINZELNE_SITZUNG = /^\/v1\/checkout\/sessions\/([^/]+)$/;
const KASSE_SCHLIESSEN_WEG = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/;
const STRIPE_KUNDEN = "/v1/customers";
const EINZELNER_KUNDE = /^\/v1\/customers\/([^/]+)$/;
const STRIPE_ABOS = "/v1/subscriptions";
const STRIPE_EREIGNISSE = "/v1/events";
const BREVO_MAIL = "/v3/smtp/email";

export const ALARM_PFAD = "/alarm-eingang";

const MAIL_SENDEN = "Mail senden";
const ALARM_SENDEN = "Alarm senden";
const SITZUNG_VERMERKEN = "Metadaten an die Checkout-Sitzung schreiben";
const KASSE_ANLEGEN = "Checkout-Sitzung anlegen";
const KASSE_SCHLIESSEN = "Checkout-Sitzung ungültig machen";
export const ABOS_LESEN = "Abos";
export const SITZUNG_LESEN = "Checkout-Sitzung";
export const ANLEGEN = "WorkOS-Nutzer anlegen";
export const ANMELDEN = "bei WorkOS anmelden";
export const NUTZER_AENDERN = "WorkOS-Nutzer ändern";
export const KUNDEN_AENDERN = "Stripe-Kunden ändern";
export const SUCHE_NACH_EMAIL = "WorkOS-Nutzer nach E-Mail suchen";
export const SUCHE_NACH_KENNUNG = "WorkOS-Nutzer nach Kauf suchen";

export const ZUSTIMMUNG = Object.freeze({
  zustimmung_wortlaut: "Ich verlange ausdrücklich, dass die Leistung sofort beginnt.",
  zustimmung_am: "2026-12-24T18:00:00.000Z",
});
const MERKMAL = Object.freeze({ kauf_ohne_konto: "1" });

const wieWorkos = (email) => email.trim().toLowerCase();
const antwort = (status, koerper) => ({ status, koerper });
const liste = (data) => antwort(HTTP_OK, { object: "list", data, has_more: false, list_metadata: { before: null, after: null } });
const nichtDa = () => antwort(HTTP_NICHT_DA, { code: "entity_not_found", error: { code: "resource_missing", message: "nicht da" } });
const workosLehntAb = (code) => antwort(HTTP_UNGUELTIG, { code, message: code });
const alsJson = (kopf) => /^application\/json\b/i.test(kopf.get("content-type") ?? "");
const keinJson = () => antwort(HTTP_UNGUELTIG, { code: "invalid_request_parameters", message: "Request body must be JSON." });
const einesOder404 = (eintrag) => (eintrag ? antwort(HTTP_OK, eintrag) : nichtDa());

function workosBestand() {
  const nutzer = [];

  function anlegen({ email, vorname = null, nachname = null, kennung = null }) {
    const neu = {
      object: "user",
      id: `user_${randomUUID().replaceAll("-", "")}`,
      email: wieWorkos(email),
      email_verified: false,
      first_name: vorname,
      last_name: nachname,
      external_id: kennung,
    };
    nutzer.push(neu);
    return neu;
  }

  function anlegenAufAnfrage(felder, kopf) {
    if (!alsJson(kopf)) return keinJson();
    const email = wieWorkos(felder.email);
    if (nutzer.some((einer) => einer.email === email)) {
      return antwort(HTTP_UNGUELTIG, { code: "user_creation_error", message: "Could not create user.", errors: [{ code: "email_not_available" }] });
    }
    if (felder.external_id && nutzer.some((einer) => einer.external_id === felder.external_id)) {
      return antwort(HTTP_UNGUELTIG, { code: "external_id_already_used", message: "external_id already used" });
    }
    const neu = anlegen({ email, vorname: felder.first_name, nachname: felder.last_name, kennung: felder.external_id });
    if (felder.email_verified === true) neu.email_verified = true;
    return antwort(HTTP_ANGELEGT, neu);
  }

  function aendern(einer, { email, email_verified: bestaetigt = einer.email_verified }) {
    const neu = wieWorkos(email ?? einer.email);
    if (neu !== einer.email && einer.email_verified) return workosLehntAb("email_already_verified");
    if (nutzer.some((anderer) => anderer !== einer && anderer.email === neu)) return workosLehntAb("email_not_available");
    Object.assign(einer, { email: neu, email_verified: bestaetigt });
    return antwort(HTTP_OK, einer);
  }

  return {
    nutzer,
    anlegen,
    anlegenAufAnfrage,
    aendernAufAnfrage: (id, felder, kopf) => {
      if (!alsJson(kopf)) return keinJson();
      const einer = nutzer.find((kandidat) => kandidat.id === id);
      return einer ? aendern(einer, felder) : nichtDa();
    },
    vergessen: (id) => nutzer.splice(nutzer.findIndex((einer) => einer.id === id), 1),
    mitEmail: (email) => nutzer.filter((einer) => email === null || einer.email === wieWorkos(email)),
    mitKennung: (kennung) => nutzer.find((einer) => einer.external_id === kennung),
    mitId: (id) => nutzer.find((einer) => einer.id === id),
  };
}

function aboBeiStripe({
  id,
  kunde,
  preis,
  betrag,
  status = "active",
  sprache = "de",
  rechnung = `in_${id}`,
  rabatte = [],
  beginn = PERIODENBEGINN,
  ende = PERIODENENDE,
}) {
  const beendet = status === "canceled";
  return {
    id,
    object: "subscription",
    customer: kunde,
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    ended_at: beendet ? PERIODENBEGINN : null,
    start_date: PERIODENBEGINN,
    default_payment_method: null,
    latest_invoice: rechnung,
    discounts: rabatte,
    metadata: { sprache },
    items: {
      object: "list",
      data: [{ id: `si_${id}`, price: { id: preis, unit_amount: betrag }, current_period_start: beginn, current_period_end: ende }],
    },
  };
}

function felderUnter(felder, vorsatz) {
  const passende = [...felder].filter(([feld]) => feld.startsWith(`${vorsatz}[`) && feld.endsWith("]"));
  return Object.fromEntries(passende.map(([feld, wert]) => [feld.slice(vorsatz.length + 1, -1), wert]));
}

const stripeLehntAb = (code) => antwort(HTTP_UNGUELTIG, { error: { type: "invalid_request_error", code, message: code } });

function kassen({ sitzungen, kunden }) {
  function kundeAnlegen() {
    const kunde = { id: `cus_vom_double_${kunden.length + 1}`, object: "customer", email: null };
    kunden.push(kunde);
    return antwort(HTTP_OK, kunde);
  }

  function anlegen(rumpf) {
    const felder = new URLSearchParams(rumpf);
    const kunde = felder.get("customer");
    if (kunde === null && [...felder.keys()].some((feld) => feld.startsWith("customer_update["))) return stripeLehntAb("customer_update_without_customer");
    const id = `cs_kasse_${sitzungen.length + 1}`;
    const kasse = {
      id,
      object: "checkout.session",
      mode: felder.get("mode"),
      ui_mode: felder.get("ui_mode"),
      customer: kunde,
      customer_details: null,
      customer_email: null,
      status: "open",
      payment_status: "unpaid",
      subscription: null,
      locale: felder.get("locale"),
      return_url: felder.get("return_url"),
      client_secret: `${id}_secret_vom_double`,
      metadata: felderUnter(felder, "metadata"),
    };
    sitzungen.push(kasse);
    return antwort(HTTP_OK, kasse);
  }

  function schliessen(kasse) {
    if (!kasse) return nichtDa();
    if (kasse.status !== "open") return stripeLehntAb("checkout_session_not_open");
    Object.assign(kasse, { status: "expired" });
    return antwort(HTTP_OK, kasse);
  }

  return { anlegen, schliessen, kundeAnlegen };
}

function stripeBestand() {
  const sitzungen = [];
  const kunden = [];
  const abos = [];
  const ereignisse = [];

  function kaufAnlegen({
    kunde,
    preis,
    email,
    name = "Max Muster",
    sprache = "de",
    metadata = { ...MERKMAL, ...ZUSTIMMUNG },
    sitzung = "complete",
    aboStatus = "active",
    id = `cs_${kunde}`,
    ...weitereAngabenZumAbo
  }) {
    const abo = aboBeiStripe({ id: `sub_${kunde}`, kunde, preis, status: aboStatus, sprache, ...weitereAngabenZumAbo });
    abos.push(abo);
    kunden.push({ id: kunde, object: "customer", address: null, email });
    const bezahlt = {
      id,
      object: "checkout.session",
      mode: "subscription",
      ui_mode: "elements",
      customer: kunde,
      customer_details: { email, name, individual_name: null, phone: null, address: { country: "DE" } },
      customer_email: null,
      status: sitzung,
      payment_status: sitzung === "complete" ? "paid" : "unpaid",
      subscription: abo.id,
      locale: sprache,
      metadata: { ...metadata },
    };
    sitzungen.push(bezahlt);
    return { kunde, abo, sitzung: bezahlt };
  }

  return { sitzungen, abos, kunden, ereignisse, kaufAnlegen, kassen: kassen({ sitzungen, kunden }) };
}

const desKunden = (eintraege, { searchParams }) => eintraege.filter(({ customer }) => customer === searchParams.get("customer"));

function kundeAufgeklappt(stripe, abo) {
  const kunde = stripe.kunden.find(({ id }) => id === abo.customer);
  return kunde && "address" in kunde ? { ...abo, customer: structuredClone(kunde) } : abo;
}

function aboAufgeklappt(stripe, sitzung, { mitKunde, adresse }) {
  const gefunden = stripe.abos.find(({ id }) => id === sitzung.subscription);
  if (!gefunden) return sitzung;
  const abo = aboWieStripe(gefunden, adresse, "data.subscription.");
  return { ...sitzung, subscription: mitKunde ? kundeAufgeklappt(stripe, abo) : abo };
}

function sitzungenAuflisten(stripe, adresse) {
  const status = adresse.searchParams.get("status");
  const aufklappen = adresse.searchParams.getAll("expand[]");
  const mitKunde = aufklappen.includes("data.subscription.customer");
  const mitAbo = aufklappen.some((pfad) => pfad === "data.subscription" || pfad.startsWith("data.subscription."));
  const gefunden = desKunden(stripe.sitzungen, adresse).filter((sitzung) => !status || sitzung.status === status);
  return liste(mitAbo ? gefunden.map((sitzung) => aboAufgeklappt(stripe, sitzung, { mitKunde, adresse })) : gefunden);
}

function abosAuflisten(stripe, adresse) {
  const auchBeendete = adresse.searchParams.get("status") === "all";
  const gefunden = desKunden(stripe.abos, adresse)
    .filter(({ status }) => auchBeendete || status !== "canceled")
    .map((abo) => aboWieStripe(abo, adresse));
  const mitKunde = adresse.searchParams.getAll("expand[]").includes("data.customer");
  return liste(mitKunde ? gefunden.map((abo) => kundeAufgeklappt(stripe, abo)) : gefunden);
}

const METADATUM = /^metadata\[(.+)\]$/;

function metadatenSchreiben(sitzung, rumpf) {
  if (!sitzung) return nichtDa();
  const { metadata } = sitzung;
  for (const [feld, wert] of new URLSearchParams(rumpf)) {
    const name = METADATUM.exec(feld)?.[1];
    if (name && wert === "") delete metadata[name];
    else if (name) metadata[name] = wert;
  }
  return antwort(HTTP_OK, sitzung);
}

function kundenAendern(kunde, rumpf) {
  if (!kunde) return nichtDa();
  const email = new URLSearchParams(rumpf).get("email");
  if (email !== null) Object.assign(kunde, { email });
  return antwort(HTTP_OK, kunde);
}

function inhaberBestaetigen(nutzer) {
  Object.assign(nutzer, { email_verified: true });
  return antwort(HTTP_OK, { user: { ...nutzer }, access_token: "h.e30.s" });
}

function alarmAnnehmen(alarme, { incident, text }) {
  alarme.push({ ...incident, text });
  return antwort(HTTP_OK, {});
}

const mitTiefengrenze = (auflisten) => (stripe, adresse) => (expandZuTief(adresse) ? stripeLehntAb("property_expansion_max_depth") : auflisten(stripe, adresse));
const sitzungenZeigen = mitTiefengrenze(sitzungenAuflisten);
const abosZeigen = mitTiefengrenze(abosAuflisten);

function mailAnnehmen(mails, { to, subject, textContent }) {
  mails.push({ to: to.map(({ email }) => email), subject, text: textContent });
  return antwort(HTTP_ANGELEGT, { messageId: `<${randomUUID()}@smtp-relay.mailin.fr>` });
}

const wegeZu = ({ workos, stripe, anmeldung, alarme, mails }) => [
  [MAIL_SENDEN, "POST", new RegExp(`^${BREVO_MAIL}$`), ({ json }) => mailAnnehmen(mails, json())],
  [ALARM_SENDEN, "POST", new RegExp(`^${ALARM_PFAD}$`), ({ json }) => alarmAnnehmen(alarme, json())],
  [ANLEGEN, "POST", new RegExp(`^${WORKOS_NUTZER}$`), ({ json, kopf }) => workos.anlegenAufAnfrage(json(), kopf)],
  [SUCHE_NACH_EMAIL, "GET", new RegExp(`^${WORKOS_NUTZER}$`), ({ adresse }) => liste(workos.mitEmail(adresse.searchParams.get("email")))],
  [SUCHE_NACH_KENNUNG, "GET", NACH_KENNUNG_DES_KAUFS, ({ kennung }) => einesOder404(workos.mitKennung(kennung))],
  ["WorkOS-Nutzer lesen", "GET", EINZELNER_NUTZER, ({ kennung }) => einesOder404(workos.mitId(kennung))],
  [NUTZER_AENDERN, "PUT", EINZELNER_NUTZER, ({ kennung, json, kopf }) => workos.aendernAufAnfrage(kennung, json(), kopf)],
  [ANMELDEN, "POST", new RegExp(`^${WORKOS_ANMELDUNG}$`), () => inhaberBestaetigen(anmeldung.nutzer)],
  ["Checkout-Sitzungen", "GET", new RegExp(`^${STRIPE_SITZUNGEN}$`), ({ adresse }) => sitzungenZeigen(stripe, adresse)],
  [SITZUNG_LESEN, "GET", EINZELNE_SITZUNG, ({ kennung }) => einesOder404(stripe.sitzungen.find(({ id }) => id === kennung))],
  [SITZUNG_VERMERKEN, "POST", EINZELNE_SITZUNG, ({ kennung, rumpf }) => metadatenSchreiben(stripe.sitzungen.find(({ id }) => id === kennung), rumpf)],
  [KASSE_ANLEGEN, "POST", new RegExp(`^${STRIPE_SITZUNGEN}$`), ({ rumpf }) => stripe.kassen.anlegen(rumpf)],
  [KASSE_SCHLIESSEN, "POST", KASSE_SCHLIESSEN_WEG, ({ kennung }) => stripe.kassen.schliessen(stripe.sitzungen.find(({ id }) => id === kennung))],
  ["Stripe-Kunden anlegen", "POST", new RegExp(`^${STRIPE_KUNDEN}$`), () => stripe.kassen.kundeAnlegen()],
  [KUNDEN_AENDERN, "POST", EINZELNER_KUNDE, ({ kennung, rumpf }) => kundenAendern(stripe.kunden.find(({ id }) => id === kennung), rumpf)],
  [ABOS_LESEN, "GET", new RegExp(`^${STRIPE_ABOS}$`), ({ adresse }) => abosZeigen(stripe, adresse)],
  ["Ereignisse", "GET", new RegExp(`^${STRIPE_EREIGNISSE}$`), () => liste(stripe.ereignisse)],
];

function verlangtSchluessel({ adresse, kopf, schluessel }) {
  return adresse.pathname.startsWith(WORKOS_NUTZER) && kopf.get("authorization") !== `Bearer ${schluessel}`;
}

export function anbieterMitKaeufen({ workosSchluessel }) {
  const workos = workosBestand();
  const stripe = stripeBestand();
  const anmeldung = { nutzer: null };
  const alarme = [];
  const mails = [];
  const wege = wegeZu({ workos, stripe, anmeldung, alarme, mails });
  const angelegt = [];
  const aufrufe = [];
  const halte = [];
  let stoerung = () => null;

  async function antworte({ adresse, methode, kopf, rumpf }) {
    if (verlangtSchluessel({ adresse, kopf, schluessel: workosSchluessel })) return antwort(HTTP_NICHT_ANGEMELDET, { message: "Unauthorized" });
    aufrufe.push({ methode, pfad: adresse.pathname, felder: new URLSearchParams(rumpf) });
    const weg = wege.find(([, wegMethode, muster]) => wegMethode === methode && muster.test(adresse.pathname));
    if (!weg) return nichtDa();
    const [vorgang, , muster, bearbeiten] = weg;
    const kennung = decodeURIComponent(adresse.pathname.match(muster)[1] ?? "");
    const json = () => JSON.parse(rumpf);
    if (vorgang === ANLEGEN) angelegt.push(json());
    const ausfuehren = () => bearbeiten({ adresse, kennung, json, kopf, rumpf });
    const gestoert = stoerung({ vorgang, pfad: adresse.pathname, json, ausfuehren });
    if (gestoert) return gestoert;
    const halt = halte.findIndex((einer) => einer.vorgang === vorgang);
    if (halt < 0) return ausfuehren();
    const [{ nachAusfuehrung, erreicht, frei }] = halte.splice(halt, 1);
    const vorab = nachAusfuehrung ? ausfuehren() : null;
    erreicht();
    const ersatz = await frei;
    return ersatz ?? vorab ?? ausfuehren();
  }

  function anhalten(vorgang, { nachAusfuehrung = false } = {}) {
    const { promise: angekommen, resolve: erreicht } = Promise.withResolvers();
    const { promise: frei, resolve: weiter } = Promise.withResolvers();
    halte.push({ vorgang, nachAusfuehrung, erreicht, frei });
    return { angekommen, weiter };
  }

  return {
    workos,
    stripe,
    angelegt,
    aufrufe,
    alarme,
    mails,
    anhalten,
    meldetSichAn: (nutzer) => {
      anmeldung.nutzer = nutzer;
    },
    stoere: (neu) => {
      stoerung = neu;
    },
    stoerungBeheben: () => {
      stoerung = () => null;
    },
    async fetchAttrappe(ziel, optionen = {}) {
      const { status, koerper } = await antworte({
        adresse: new URL(String(ziel)),
        methode: optionen.method ?? "GET",
        kopf: new Headers(optionen.headers),
        rumpf: String(optionen.body ?? ""),
      });
      return Response.json(koerper, { status });
    },
    async serverAntwort({ req, body, res }) {
      const { status, koerper } = await antworte({
        adresse: new URL(req.url, "http://anbieter.invalid"),
        methode: req.method,
        kopf: new Headers(req.headers),
        rumpf: body,
      });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(koerper));
    },
  };
}

export const kaufGemeldet = ({ kunde, sitzung }) => ({
  id: `evt_${randomUUID()}`,
  object: "event",
  type: "checkout.session.completed",
  created: PERIODENBEGINN,
  data: { object: { object: "checkout.session", id: sitzung.id, customer: kunde } },
});

export const aboGemeldet = ({ kunde, abo }) => ({
  id: `evt_${randomUUID()}`,
  object: "event",
  type: "customer.subscription.created",
  created: PERIODENBEGINN,
  data: { object: { object: "subscription", id: abo.id, customer: kunde } },
});
