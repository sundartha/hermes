import { randomUUID } from "node:crypto";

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
const STRIPE_ABOS = "/v1/subscriptions";
const STRIPE_EREIGNISSE = "/v1/events";

export const ALARM_PFAD = "/alarm-eingang";

export const ALARM_SENDEN = "Alarm senden";
export const SITZUNG_VERMERKEN = "Metadaten an die Checkout-Sitzung schreiben";
export const ANLEGEN = "WorkOS-Nutzer anlegen";
export const SUCHE_NACH_EMAIL = "WorkOS-Nutzer nach E-Mail suchen";

export const ZUSTIMMUNG = Object.freeze({
  zustimmung_wortlaut: "Ich verlange ausdrücklich, dass die Leistung sofort beginnt.",
  zustimmung_am: "2026-12-24T18:00:00.000Z",
});
const MERKMAL = Object.freeze({ kauf_ohne_konto: "1" });

const wieWorkos = (email) => email.trim().toLowerCase();
const antwort = (status, koerper) => ({ status, koerper });
const liste = (data) => antwort(HTTP_OK, { object: "list", data, has_more: false, list_metadata: { before: null, after: null } });
const nichtDa = () => antwort(HTTP_NICHT_DA, { code: "entity_not_found", error: { code: "resource_missing", message: "nicht da" } });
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

  function anlegenAufAnfrage(felder) {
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

  return {
    nutzer,
    anlegen,
    anlegenAufAnfrage,
    vergessen: (id) => nutzer.splice(nutzer.findIndex((einer) => einer.id === id), 1),
    mitEmail: (email) => nutzer.filter((einer) => email === null || einer.email === wieWorkos(email)),
    mitKennung: (kennung) => nutzer.find((einer) => einer.external_id === kennung),
    mitId: (id) => nutzer.find((einer) => einer.id === id),
  };
}

export function aboBeiStripe({ id, kunde, preis, status = "active", sprache = "de" }) {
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
    latest_invoice: `in_${id}`,
    metadata: { sprache },
    items: {
      object: "list",
      data: [{ id: `si_${id}`, price: { id: preis }, current_period_start: PERIODENBEGINN, current_period_end: PERIODENENDE }],
    },
  };
}

export const stripeKunde = (kunde, address = null) => ({ id: kunde, object: "customer", address });

function stripeBestand() {
  const sitzungen = [];
  const abos = [];
  const ereignisse = [];
  const kunden = new Map();
  const aboAbfragen = [];

  function kaufAnlegen({
    kunde,
    preis,
    email,
    name = "Max Muster",
    sprache = "de",
    metadata = { ...MERKMAL, ...ZUSTIMMUNG },
    sitzung = "complete",
    aboStatus = "active",
    kundeBeiStripe = stripeKunde(kunde),
  }) {
    const abo = aboBeiStripe({ id: `sub_${kunde}`, kunde, preis, status: aboStatus, sprache });
    abos.push(abo);
    if (kundeBeiStripe) kunden.set(kunde, kundeBeiStripe);
    const bezahlt = {
      id: `cs_${kunde}`,
      object: "checkout.session",
      mode: "subscription",
      ui_mode: "elements",
      customer: kunde,
      customer_details: { email, name, phone: null, address: { country: "DE" } },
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

  return { sitzungen, abos, ereignisse, kunden, aboAbfragen, kaufAnlegen };
}

const desKunden = (eintraege, { searchParams }) => eintraege.filter(({ customer }) => customer === searchParams.get("customer"));

function sitzungenAuflisten(stripe, adresse) {
  const status = adresse.searchParams.get("status");
  return liste(desKunden(stripe.sitzungen, adresse).filter((sitzung) => !status || sitzung.status === status));
}

function kundeAufgeklappt(stripe, abo) {
  const kunde = stripe.kunden.get(abo.customer);
  return kunde ? { ...abo, customer: structuredClone(kunde) } : abo;
}

function abosAuflisten(stripe, adresse) {
  stripe.aboAbfragen.push(adresse.searchParams);
  const auchBeendete = adresse.searchParams.get("status") === "all";
  const gefunden = desKunden(stripe.abos, adresse).filter(({ status }) => auchBeendete || status !== "canceled");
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

function alarmAnnehmen(alarme, { incident, text }) {
  alarme.push({ ...incident, text });
  return antwort(HTTP_OK, {});
}

const wegeZu = ({ workos, stripe, anmeldung, alarme }) => [
  [ALARM_SENDEN, "POST", new RegExp(`^${ALARM_PFAD}$`), ({ json }) => alarmAnnehmen(alarme, json())],
  [ANLEGEN, "POST", new RegExp(`^${WORKOS_NUTZER}$`), ({ json }) => workos.anlegenAufAnfrage(json())],
  [SUCHE_NACH_EMAIL, "GET", new RegExp(`^${WORKOS_NUTZER}$`), ({ adresse }) => liste(workos.mitEmail(adresse.searchParams.get("email")))],
  ["WorkOS-Nutzer nach Kauf suchen", "GET", NACH_KENNUNG_DES_KAUFS, ({ kennung }) => einesOder404(workos.mitKennung(kennung))],
  ["WorkOS-Nutzer lesen", "GET", EINZELNER_NUTZER, ({ kennung }) => einesOder404(workos.mitId(kennung))],
  [
    "bei WorkOS anmelden",
    "POST",
    new RegExp(`^${WORKOS_ANMELDUNG}$`),
    () => antwort(HTTP_OK, { user: { ...anmeldung.nutzer, email_verified: true }, access_token: "h.e30.s" }),
  ],
  ["Checkout-Sitzungen", "GET", new RegExp(`^${STRIPE_SITZUNGEN}$`), ({ adresse }) => sitzungenAuflisten(stripe, adresse)],
  ["Checkout-Sitzung", "GET", EINZELNE_SITZUNG, ({ kennung }) => einesOder404(stripe.sitzungen.find(({ id }) => id === kennung))],
  [SITZUNG_VERMERKEN, "POST", EINZELNE_SITZUNG, ({ kennung, rumpf }) => metadatenSchreiben(stripe.sitzungen.find(({ id }) => id === kennung), rumpf)],
  ["Abos", "GET", new RegExp(`^${STRIPE_ABOS}$`), ({ adresse }) => abosAuflisten(stripe, adresse)],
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
  const wege = wegeZu({ workos, stripe, anmeldung, alarme });
  const angelegt = [];
  const halte = [];
  let stoerung = () => null;

  async function antworte({ adresse, methode, kopf, rumpf }) {
    if (verlangtSchluessel({ adresse, kopf, schluessel: workosSchluessel })) return antwort(HTTP_NICHT_ANGEMELDET, { message: "Unauthorized" });
    const weg = wege.find(([, wegMethode, muster]) => wegMethode === methode && muster.test(adresse.pathname));
    if (!weg) return nichtDa();
    const [vorgang, , muster, bearbeiten] = weg;
    const kennung = decodeURIComponent(adresse.pathname.match(muster)[1] ?? "");
    const json = () => JSON.parse(rumpf);
    if (vorgang === ANLEGEN) angelegt.push(json());
    const ausfuehren = () => bearbeiten({ adresse, kennung, json, rumpf });
    const gestoert = stoerung({ vorgang, pfad: adresse.pathname, ausfuehren });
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
    alarme,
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

export const aboVerlaengert = ({ kunde, abo }) => ({ ...aboGemeldet({ kunde, abo }), type: "customer.subscription.updated" });
