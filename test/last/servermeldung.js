const KUMULATIV = 2;

const alsAttribute = (werte) => Object.entries(werte).map(([key, stringValue]) => ({ key, value: { stringValue } }));
const messpunkt = (wert, attribute = {}) => ({ attributes: alsAttribute(attribute), startTimeUnixNano: "0", timeUnixNano: "0", asDouble: wert });
const stand = (name, punkte) => ({ name, description: "", unit: "", gauge: { dataPoints: punkte } });
const zaehler = (name, punkte) => ({ name, description: "", unit: "", sum: { dataPoints: punkte, aggregationTemporality: KUMULATIV, isMonotonic: true } });
const jeArt = (werte) => Object.entries(werte).map(([art, wert]) => messpunkt(wert, { art }));

export function servermeldung(instanz, { verzoegerungMs = 10, wartendeZugriffe = 0, alterS = { nummernkauf: 0 }, abgelehnt } = {}) {
  const metrics = [
    stand("hermes.eventloop.delay.p99", [messpunkt(verzoegerungMs)]),
    stand("hermes.db.pool.waiting", [messpunkt(wartendeZugriffe)]),
    stand("hermes.queue.oldest_age", jeArt(alterS)),
    stand("hermes.lines.occupied", [messpunkt(0, { anbieter: "telnyx" }), messpunkt(0, { anbieter: "elevenlabs" })]),
    stand("hermes.lines.capacity", [messpunkt(500, { anbieter: "telnyx" }), messpunkt(500, { anbieter: "elevenlabs" })]),
    ...(abgelehnt === undefined ? [] : [zaehler("hermes.call.denied", [messpunkt(abgelehnt, { grund: "ausgelastet" })])]),
  ];
  return { resourceMetrics: [{ resource: { attributes: alsAttribute({ "service.name": "hermes", "service.instance.id": instanz }) }, scopeMetrics: [{ scope: { name: "hermes" }, metrics }] }] };
}
