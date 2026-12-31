import { reihe, SENDETAKT_S } from "../last/prometheus-nachbau.js";

export const MINUTEN_SEIT_START = 240;
const instanzVon = (dienst, instanz) => `${dienst}-68f8bd56b6-${instanz}`;
const minutenSeitStart = (vorS) => MINUTEN_SEIT_START - Math.floor(vorS / SENDETAKT_S);

export function sendetVon(dienst, instanz = "a") {
  const eigene = (labels) => ({ instance: instanzVon(dienst, instanz), job: "hermes", ...labels });
  const stand = (name, labels, wert) => [reihe(name, eigene(labels), () => wert)];
  const zaehler = (name, labels, jeMinute) => [reihe(name, eigene(labels), (vorS) => jeMinute * minutenSeitStart(vorS))];
  const verteilung = (name, labels, { grenzen, wert, jeMinute }) => [
    ...zaehler(`${name}_sum`, labels, wert * jeMinute),
    ...zaehler(`${name}_count`, labels, jeMinute),
    ...grenzen.flatMap((grenze) => zaehler(`${name}_bucket`, { ...labels, le: String(grenze) }, wert <= grenze ? jeMinute : 0)),
    ...zaehler(`${name}_bucket`, { ...labels, le: "+Inf" }, jeMinute),
  ];
  return { stand, zaehler, verteilung };
}

const GRENZEN_MS = [10, 20, 30, 50, 100, 250, 500, 1000, 2500, 10_000];
const GRENZEN_SPEICHERN_S = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const GRENZEN_WARTEZEIT_S = [0.25, 0.5, 1, 2, 4, 8, 15, 30, 60];
const GRENZEN_ANNAHME_S = [5, 10, 25, 50, 75, 100];
const GRENZEN_GESPRAECH_S = [...GRENZEN_ANNAHME_S, 250, 500, 750, 1000, 2500, 5000];

export function alleMessgroessen(dienst, { menge, dauerS }) {
  const { stand, zaehler, verteilung } = sendetVon(dienst);
  const inMs = { grenzen: GRENZEN_MS, wert: dauerS * 1000, jeMinute: menge };
  const inS = (grenzen) => ({ grenzen, wert: dauerS, jeMinute: menge });
  const telnyx = { anbieter: "telnyx" };
  const ausgehend = { direction: "outbound" };
  const kundenMitErgebnis = { kennzahl: "kunden_mit_ergebnis", zeitraum: "2027-01-04", merkmal: "gesamt", auspraegung: "gesamt" };
  const haeufigkeit = { ...kundenMitErgebnis, kennzahl: "haeufigkeit" };
  const haeufigkeitAusgehend = { ...haeufigkeit, merkmal: "richtung", auspraegung: "outbound" };
  const gelingen = { ...kundenMitErgebnis, kennzahl: "gelingen" };
  const gelingenMailbox = { ...gelingen, merkmal: "grund", auspraegung: "mailbox" };
  const nachfassen = { ...kundenMitErgebnis, kennzahl: "nachfassen" };
  const anrufeNachSprache = { ...kundenMitErgebnis, kennzahl: "anrufe", merkmal: "sprache", auspraegung: "de" };
  const start = { ...kundenMitErgebnis, kennzahl: "start" };
  const startErgebnis = { ...start, merkmal: "stufe", auspraegung: "ergebnis" };
  const bleiben = { kennzahl: "bleiben", zeitraum: "2027-02-01", merkmal: "startmonat", auspraegung: "2027-01" };
  return [
    stand("hermes_today_calls", { ...ausgehend, ergebnis: "angenommen" }, menge),
    stand("hermes_today_calls", { ...ausgehend, ergebnis: "laufend" }, menge),
    stand("hermes_today_talk_time_seconds", ausgehend, menge),
    stand("hermes_today_consults", {}, menge),
    stand("hermes_today_cost_usd", ausgehend, menge),
    stand("hermes_today_signups", {}, menge),
    stand("hermes_subscriptions", { plan: "plus" }, menge),
    stand("hermes_customers_part", kundenMitErgebnis, menge),
    stand("hermes_customers_base", kundenMitErgebnis, menge * 2),
    stand("hermes_customers_part", haeufigkeit, menge * 5),
    stand("hermes_customers_base", haeufigkeit, menge * 2),
    stand("hermes_customers_part", haeufigkeitAusgehend, menge * 3),
    stand("hermes_customers_base", haeufigkeitAusgehend, menge * 2),
    stand("hermes_customers_part", gelingen, menge * 3),
    stand("hermes_customers_base", gelingen, menge * 4),
    stand("hermes_customers_part", gelingenMailbox, menge),
    stand("hermes_customers_base", gelingenMailbox, menge * 4),
    stand("hermes_customers_part", nachfassen, menge),
    stand("hermes_customers_base", nachfassen, menge * 3),
    stand("hermes_customers_part", anrufeNachSprache, menge),
    stand("hermes_customers_base", anrufeNachSprache, menge * 2),
    stand("hermes_customers_part", start, menge),
    stand("hermes_customers_base", start, menge * 2),
    stand("hermes_customers_part", startErgebnis, menge),
    stand("hermes_customers_base", startErgebnis, menge * 2),
    stand("hermes_customers_part", bleiben, menge),
    stand("hermes_customers_base", bleiben, menge * 2),
    stand("hermes_eventloop_delay_p99_milliseconds", {}, menge),
    stand("hermes_eventloop_delay_max_milliseconds", {}, menge),
    stand("hermes_db_pool_open", {}, menge),
    stand("hermes_db_pool_waiting", {}, menge),
    stand("hermes_db_connections_used", {}, menge),
    stand("hermes_db_connections_limit", {}, menge),
    stand("hermes_db_transaction_oldest_age_seconds", {}, menge),
    stand("hermes_db_rows_dead_share", { tabelle: "alle Tabellen" }, menge),
    stand("hermes_db_rows_dead", { tabelle: "alle Tabellen" }, menge),
    stand("hermes_db_rows_counted", { tabelle: "alle Tabellen" }, menge),
    stand("hermes_queue_length", { art: "outbound" }, menge),
    stand("hermes_queue_oldest_age_seconds", { art: "outbound" }, menge),
    stand("hermes_lines_occupied", telnyx, menge),
    stand("hermes_lines_capacity", telnyx, menge),
    stand("hermes_deadline_round_max_milliseconds", {}, menge),
    zaehler("hermes_anbieter_aufrufe_total", { ...telnyx, vorgang: "anruf-waehlen", ergebnis: "ok" }, menge),
    zaehler("hermes_anbieter_aufrufe_total", { ...telnyx, vorgang: "anruf-waehlen", ergebnis: "fehler" }, menge),
    zaehler("hermes_db_statements_total", {}, menge),
    zaehler("hermes_call_started_total", ausgehend, menge),
    zaehler("hermes_call_denied_total", { grund: "blocked" }, menge),
    zaehler("hermes_call_ended_total", { ...ausgehend, ergebnis: "failed", grund: "busy" }, menge),
    zaehler("hermes_store_save_failed_total", {}, menge),
    zaehler("hermes_call_deadline_missed_total", { frist: "abschluss" }, menge),
    zaehler("hermes_http_server_ohne_route_total", { method: "GET", status_class: "4xx" }, menge),
    zaehler("hermes_cost_collect_failed_total", { quelle: "elevenlabs" }, menge),
    zaehler("hermes_cost_collect_failed_total", { quelle: "telnyx" }, menge),
    zaehler("hermes_cost_collect_failed_total", { quelle: "loeschen" }, menge),
    zaehler("hermes_stripe_subscription_conflict_total", {}, menge),
    zaehler("hermes_number_order_given_up_total", {}, menge),
    zaehler("hermes_transcript_overdue_total", {}, menge),
    zaehler("hermes_werkzeug_aufrufe_total", { werkzeug: "place_call", assistent: "chatgpt", ergebnis: "ok" }, menge),
    verteilung("hermes_http_server_duration_milliseconds", { route: "/api/calls", method: "GET", status_class: "2xx" }, inMs),
    verteilung("hermes_http_server_duration_milliseconds", { route: "/api/calls", method: "GET", status_class: "5xx" }, inMs),
    verteilung("hermes_http_server_duration_milliseconds", { route: "/api/self-service/billing/checkout-session", method: "POST", status_class: "2xx" }, inMs),
    verteilung("hermes_anbieter_dauer_milliseconds", { ...telnyx, vorgang: "anruf-waehlen" }, inMs),
    verteilung("hermes_call_duration_seconds", ausgehend, inS(GRENZEN_GESPRAECH_S)),
    verteilung("hermes_call_answer_time_seconds", ausgehend, inS(GRENZEN_ANNAHME_S)),
    verteilung("hermes_store_save_duration_seconds", {}, inS(GRENZEN_SPEICHERN_S)),
    verteilung("hermes_wartezeit_seconds", { strecke: "auftrag_bis_gewaehlt" }, inS(GRENZEN_WARTEZEIT_S)),
  ].flat();
}
