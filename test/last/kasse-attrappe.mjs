const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_FALSCH = 400;
const HTTP_NICHT_ERLAUBT = 401;
const HTTP_KONFLIKT = 409;

export const KASSE_OEFFNEN = "/api/self-service/billing/checkout-session";
export const KASSE_BEREIT = "/api/self-service/billing/checkout-bereit";
export const KASSE_BEZAHLEN = "/ersatz/kasse-bezahlen";
export const KASSE_RUECKKEHR = "/api/self-service/billing/return";

export const KASSE = "cs_test_kasse_kundenweg";
export const FASSUNG = "fassung-widerruf-kundenweg";
export const KAUF_COOKIE = "__Host-kauf";
export const KAUF = "kauf-kundenweg-wert";
const FREMDE_RUECKKEHR = "https://rueckkehr.example.invalid/api/self-service/billing/return?session_id={CHECKOUT_SESSION_ID}";

const antwort = (status, { body = "", headers = {}, cookies = {} } = {}) => ({ status, body, headers, cookies, timings: { duration: 1 } });
export const jsonAntwort = (wert, status = HTTP_OK) => antwort(status, { body: JSON.stringify(wert), headers: { "Content-Type": "application/json" } });

const kopfWert = (kopf, name) => String(Object.entries(kopf ?? {}).find(([schluessel]) => schluessel.toLowerCase() === name)?.[1] ?? "");
const traegtKauf = (kopf) =>
  kopfWert(kopf, "cookie")
    .split(";")
    .some((paar) => paar.trim() === `${KAUF_COOKIE}=${KAUF}`);

function oeffne({ koerper }) {
  if (!JSON.parse(koerper).plan) return jsonAntwort({ error: "plan_required" }, HTTP_FALSCH);
  const kasse = { kasse: KASSE, clientSecret: `${KASSE}_secret`, email: null, zustimmung: { fassung: FASSUNG, text: "Ich stimme zu." }, nummernlaender: ["DE"] };
  return { ...jsonAntwort(kasse), cookies: { [KAUF_COOKIE]: [{ name: KAUF_COOKIE, value: KAUF }] } };
}

function gibFrei({ kopf, koerper }) {
  const { kasse, zustimmung } = JSON.parse(koerper);
  if (!zustimmung) return jsonAntwort({ error: "consent_required" }, HTTP_FALSCH);
  if (zustimmung.fassung !== FASSUNG) return jsonAntwort({ error: "consent_outdated" }, HTTP_KONFLIKT);
  if (!traegtKauf(kopf) || kasse !== KASSE) return jsonAntwort({ error: "checkout_expired" }, HTTP_KONFLIKT);
  return jsonAntwort({ bereit: true });
}

function kehreZurueck({ url }) {
  if (url.searchParams.get("session_id") !== KASSE) return jsonAntwort({ error: "session_id_required" }, HTTP_FALSCH);
  return antwort(HTTP_WEITERLEITUNG, { headers: { Location: `/app/nummer?sub=ok&tarif=${url.searchParams.get("plan")}` } });
}

export function kassenWege({ staging, ersatz, zugang, istAngemeldet }) {
  const mitSitzung = (weg) => (anfrage) => (istAngemeldet(anfrage.kopf) ? weg(anfrage) : antwort(HTTP_NICHT_ERLAUBT));
  const bezahle = ({ kopf, koerper }) => {
    if (kopfWert(kopf, "authorization") !== `Bearer ${zugang}`) return antwort(HTTP_NICHT_ERLAUBT);
    if (JSON.parse(koerper).kasse !== KASSE) return jsonAntwort({ error: { message: "Kasse unbekannt oder nicht offen" } }, HTTP_FALSCH);
    return jsonAntwort({ id: KASSE, status: "complete", payment_status: "paid", return_url: FREMDE_RUECKKEHR });
  };
  return {
    [`POST ${staging}${KASSE_OEFFNEN}`]: mitSitzung(oeffne),
    [`POST ${staging}${KASSE_BEREIT}`]: mitSitzung(gibFrei),
    [`POST ${ersatz}${KASSE_BEZAHLEN}`]: bezahle,
    [`GET ${staging}${KASSE_RUECKKEHR}`]: mitSitzung(kehreZurueck),
  };
}
