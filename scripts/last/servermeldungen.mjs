import { ANBIETER } from "../../src/anrufe/leitungsplaetze.ts";
import { metrikenVon, startEmpfaenger } from "../../test/gemeinsam/otlp-empfaenger.js";
import { fasseAblesungenZusammen, nichtGemessen } from "./messwert.mjs";

const NEUE_MELDUNG = "aenderung";
const MELDUNG_FRIST_MS = 300_000;
const INSTANZ = "service.instance.id";
const UNVOLLSTAENDIG = "nicht_jeder_server_hat_gemeldet";
const OHNE_WERT = "server_melden_keinen_wert";

const attribut = (attribute, name) => attribute.find(({ key }) => key === name)?.value.stringValue;

function instanzVon({ inhalt }) {
  const [{ resource }] = inhalt.resourceMetrics;
  return attribut(resource.attributes, INSTANZ);
}

function punkteVon({ inhalt }, name) {
  const punkte = metrikenVon(inhalt).filter((metrik) => metrik.name === name).flatMap((metrik) => (metrik.gauge ?? metrik.sum).dataPoints);
  return punkte.map(({ attributes, asDouble, asInt }) => ({ attributes, wert: Number(asDouble ?? asInt) }));
}

const summeVon = (meldung, name) => punkteVon(meldung, name).reduce((summe, { wert }) => summe + wert, 0);

function jeServer(meldungen, { beginnMs, endeMs }) {
  const gruppen = [...Map.groupBy(meldungen, instanzVon).values()];
  const berichte = gruppen.map((eigene) => {
    const danach = eigene.find(({ um }) => um > endeMs);
    return {
      davor: eigene.findLast(({ um }) => um <= beginnMs),
      gueltige: eigene.filter((meldung) => meldung.um > beginnMs && (meldung.um <= endeMs || meldung === danach)),
    };
  });
  return berichte.filter(({ gueltige }) => gueltige.length > 0);
}

export function fasseServermeldungenZusammen(meldungen, { server, beginnMs, endeMs }) {
  const gemeldete = jeServer(meldungen, { beginnMs, endeMs });
  const vollstaendig = gemeldete.length >= server;
  const alle = vollstaendig ? gemeldete.flatMap(({ gueltige }) => gueltige) : [];
  const grund = vollstaendig ? OHNE_WERT : UNVOLLSTAENDIG;
  const spanne = (name, passt = () => true) => {
    const jeMeldung = alle.map((meldung) => punkteVon(meldung, name).filter(passt).map(({ wert }) => wert));
    return fasseAblesungenZusammen(jeMeldung.map((werte) => Math.max(...werte)), grund);
  };
  const zunahme = (name) => {
    if (!vollstaendig) return nichtGemessen(grund);
    return { wert: gemeldete.reduce((summe, { davor, gueltige }) => summe + summeVon(gueltige.at(-1), name) - (davor ? summeVon(davor, name) : 0), 0) };
  };
  const vonAnbieter = (anbieter) => ({ attributes }) => attribut(attributes, "anbieter") === anbieter;
  const plaetze = (anbieter) => ({ belegt: spanne("hermes.lines.occupied", vonAnbieter(anbieter)), moeglich: spanne("hermes.lines.capacity", vonAnbieter(anbieter)) });
  return {
    server: {
      eventloopP99Ms: spanne("hermes.eventloop.delay.p99"),
      dbPoolWartend: spanne("hermes.db.pool.waiting"),
      warteschlangeAlterS: spanne("hermes.queue.oldest_age"),
      versaeumteFristen: zunahme("hermes.call.deadline_missed"),
      abgelehnteAnrufe: zunahme("hermes.call.denied"),
    },
    leitungsplaetze: Object.fromEntries(Object.values(ANBIETER).map((anbieter) => [anbieter, plaetze(anbieter)])),
  };
}

export async function starteServermeldungen({ server, signal }) {
  const { url, exporte, ereignisse, stop } = await startEmpfaenger();
  const meldungen = [];
  ereignisse.on(NEUE_MELDUNG, () => meldungen.push({ um: Date.now(), inhalt: exporte.at(-1) }));

  const alleGemeldetNach = (endeMs) => new Set(meldungen.filter(({ um }) => um > endeMs).map(instanzVon)).size >= server;
  const warteAufAlle = (endeMs) =>
    new Promise((fertig) => {
      const beende = () => {
        clearTimeout(frist);
        ereignisse.off(NEUE_MELDUNG, pruefe);
        signal?.removeEventListener("abort", beende);
        fertig(alleGemeldetNach(endeMs));
      };
      const pruefe = () => {
        if (alleGemeldetNach(endeMs)) beende();
      };
      const frist = setTimeout(beende, MELDUNG_FRIST_MS);
      ereignisse.on(NEUE_MELDUNG, pruefe);
      signal?.addEventListener("abort", beende);
      pruefe();
    });

  return {
    url,
    async werte({ beginnMs, endeMs }) {
      const vollstaendig = await warteAufAlle(endeMs);
      return fasseServermeldungenZusammen(vollstaendig ? meldungen : [], { server, beginnMs, endeMs });
    },
    beende: stop,
  };
}
