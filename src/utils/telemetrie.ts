import { schalteScharf } from "./betriebsmessung.ts";
import { HTTP_TOO_MANY_REQUESTS } from "./http.ts";
import { MS_PER_MINUTE } from "./timer.ts";
import type { PushMetricExporter } from "@opentelemetry/sdk-metrics";

interface AnfrageMesswert {
  route: string;
  method: string;
  status: number;
  dauerMs: number;
}

interface AnbieterMesswert {
  anbieter: string;
  vorgang: string;
  ergebnis: string;
  dauerMs: number;
}

export interface Telemetrie {
  aktiv: boolean;
  messeAnfrage: (anfrage: AnfrageMesswert) => void;
  messeAnfrageOhneRoute: (anfrage: AnfrageMesswert) => void;
  messeAnbieter: (aufruf: AnbieterMesswert) => void;
  spuele: () => Promise<void>;
  stoppe: () => Promise<void>;
}

interface Einstellungen {
  url?: string;
  benutzer?: string;
  token?: string;
  instanzKennung?: string;
  version?: string;
  intervallMs?: number;
  poolZustand?: Parameters<typeof schalteScharf>[0]["poolZustand"];
  warteschlangeZustand?: Parameters<typeof schalteScharf>[0]["warteschlangeZustand"] | undefined;
  leitungsplaetzeBelegung?: Parameters<typeof schalteScharf>[0]["leitungsplaetzeBelegung"];
  tagessummen?: Parameters<typeof schalteScharf>[0]["tagessummen"];
  kundenkennzahlen?: Parameters<typeof schalteScharf>[0]["kundenkennzahlen"];
  datenbankzustand?: Parameters<typeof schalteScharf>[0]["datenbankzustand"];
}

const ANFRAGE_DAUER_NAME = "hermes.http.server.duration";
const ANFRAGE_OHNE_ROUTE_NAME = "hermes.http.server.ohne_route";
const ANBIETER_AUFRUFE_NAME = "hermes.anbieter.aufrufe";
const ANBIETER_DAUER_NAME = "hermes.anbieter.dauer";
const DAUER_GRENZEN_MS = Object.freeze({
  blitz: 10,
  sehrSchnell: 50,
  schnell: 100,
  normal: 250,
  spuerbar: 500,
  langsam: 1000,
  sehrLangsam: 2500,
  nahAmAbbruch: 10_000,
});
const ZUSATZ_GRENZEN_MS = Object.freeze({ zwanzig: 20, dreissig: 30 });
const EXPORT_INTERVALL_MS = MS_PER_MINUTE;
const EXPORT_FRIST_MS = 5000;
const METRIKEN_PFAD = "/v1/metrics";
const DIENST_NAME = "hermes";
const ANDERE = "andere";
const ERLAUBTE_METHODEN = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const STATUS_KLASSEN_ANZAHL = 6;
const STATUS_KLASSE_STELLE = 100;

function keineAktion(): undefined {
  return undefined;
}

export const KEINE_TELEMETRIE: Readonly<Telemetrie> = Object.freeze({
  aktiv: false,
  messeAnfrage: keineAktion,
  messeAnfrageOhneRoute: keineAktion,
  messeAnbieter: keineAktion,
  spuele: () => Promise.resolve(),
  stoppe: () => Promise.resolve(),
});

export { anfrageMessung } from "./anfrage-messung.ts";

let laufendeTelemetrie: Telemetrie = KEINE_TELEMETRIE;

export const anbieterMesser = Object.freeze({
  messeAnbieter: (aufruf: AnbieterMesswert) => {
    laufendeTelemetrie.messeAnbieter(aufruf);
  },
});

function statusKlasse(code: number) {
  if (code === HTTP_TOO_MANY_REQUESTS) return String(code);
  const stelle = Math.floor(code / STATUS_KLASSE_STELLE);
  return stelle >= 1 && stelle < STATUS_KLASSEN_ANZAHL ? `${String(stelle)}xx` : ANDERE;
}

export function anfrageLabelsOhneRoute({ method, status }: Pick<AnfrageMesswert, "method" | "status">): { method: string; status_class: string } {
  return {
    method: ERLAUBTE_METHODEN.has(method) ? method : ANDERE,
    status_class: statusKlasse(status),
  };
}

function anfrageLabels(anfrage: AnfrageMesswert) {
  return { route: anfrage.route, ...anfrageLabelsOhneRoute(anfrage) };
}

function anfrageGrenzen(): number[] {
  return [...Object.values(DAUER_GRENZEN_MS), ...Object.values(ZUSATZ_GRENZEN_MS)];
}

function basicAnmeldung(benutzer: string, token: string) {
  return `Basic ${Buffer.from(`${benutzer}:${token}`).toString("base64")}`;
}

async function otlpAusfuehrer({ url, benutzer, token }: { url: string; benutzer: string; token: string }): Promise<PushMetricExporter> {
  const { OTLPMetricExporter } = await import("@opentelemetry/exporter-metrics-otlp-http");
  const { AggregationTemporality, InstrumentType } = await import("@opentelemetry/sdk-metrics");
  const { meldeGescheiterteExporte } = await import("./export-meldung.ts");
  const ohneAltenMesswert = AggregationTemporality.DELTA;
  const ausfuehrer = new OTLPMetricExporter({
    url: `${url.replace(/\/+$/, "")}${METRIKEN_PFAD}`,
    headers: { Authorization: basicAnmeldung(benutzer, token) },
    timeoutMillis: EXPORT_FRIST_MS,
  });
  return {
    ...meldeGescheiterteExporte(ausfuehrer),
    selectAggregationTemporality: (art) => (art === InstrumentType.OBSERVABLE_GAUGE ? ohneAltenMesswert : ausfuehrer.selectAggregationTemporality(art)),
  };
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

function sichereAdresse(text: string) {
  let adresse: URL;
  try {
    adresse = new URL(text);
  } catch {
    return false;
  }
  if (adresse.username || adresse.password) return false;
  if (adresse.protocol === "https:") return true;
  return adresse.protocol === "http:" && LOOPBACK_HOSTS.has(adresse.hostname);
}

function otlpKonfiguriert({ url, token }: Einstellungen) {
  return typeof url === "string" && sichereAdresse(url) && Boolean(token);
}

async function baueTelemetrie({
  url = "",
  benutzer = "",
  token = "",
  instanzKennung,
  version = "",
  intervallMs = EXPORT_INTERVALL_MS,
  poolZustand = () => null,
  warteschlangeZustand = () => Promise.resolve(null),
  leitungsplaetzeBelegung,
  tagessummen,
  kundenkennzahlen,
  datenbankzustand,
}: Einstellungen = {}): Promise<Telemetrie> {
  const [{ MeterProvider, PeriodicExportingMetricReader }, { resourceFromAttributes }] = await Promise.all([
    import("@opentelemetry/sdk-metrics"),
    import("@opentelemetry/resources"),
  ]);
  const leser = new PeriodicExportingMetricReader({
    exporter: await otlpAusfuehrer({ url, benutzer, token }),
    exportIntervalMillis: intervallMs,
    exportTimeoutMillis: Math.min(EXPORT_FRIST_MS, intervallMs),
  });
  const anbieter = new MeterProvider({
    readers: [leser],
    resource: resourceFromAttributes({
      "service.name": DIENST_NAME,
      "service.instance.id": instanzKennung,
      "service.version": version,
    }),
  });
  const messer = anbieter.getMeter(DIENST_NAME);
  const dauer = messer.createHistogram(ANFRAGE_DAUER_NAME, {
    unit: "ms",
    advice: { explicitBucketBoundaries: anfrageGrenzen() },
  });
  const anbieterDauer = messer.createHistogram(ANBIETER_DAUER_NAME, {
    unit: "ms",
    advice: { explicitBucketBoundaries: Object.values(DAUER_GRENZEN_MS) },
  });
  const anfragenOhneRoute = messer.createCounter(ANFRAGE_OHNE_ROUTE_NAME);
  const anbieterAufrufe = messer.createCounter(ANBIETER_AUFRUFE_NAME);
  const beendeBetriebsmessung = schalteScharf({ meter: messer, poolZustand, warteschlangeZustand, leitungsplaetzeBelegung, tagessummen, kundenkennzahlen, datenbankzustand });
  const telemetrie: Telemetrie = {
    aktiv: true,
    messeAnfrage(anfrage: AnfrageMesswert) {
      dauer.record(anfrage.dauerMs, anfrageLabels(anfrage));
    },
    messeAnfrageOhneRoute(anfrage: AnfrageMesswert) {
      anfragenOhneRoute.add(1, anfrageLabelsOhneRoute(anfrage));
    },
    messeAnbieter({ anbieter: name, vorgang, ergebnis, dauerMs }: AnbieterMesswert) {
      anbieterAufrufe.add(1, { anbieter: name, vorgang, ergebnis });
      anbieterDauer.record(dauerMs, { anbieter: name, vorgang });
    },
    spuele: () => anbieter.forceFlush(),
    async stoppe() {
      if (laufendeTelemetrie === telemetrie) laufendeTelemetrie = KEINE_TELEMETRIE;
      beendeBetriebsmessung();
      await anbieter.shutdown();
    },
  };
  laufendeTelemetrie = telemetrie;
  return telemetrie;
}

export async function starteTelemetrie(einstellungen: Einstellungen = {}): Promise<Telemetrie> {
  if (!otlpKonfiguriert(einstellungen)) return KEINE_TELEMETRIE;
  try {
    return await baueTelemetrie(einstellungen);
  } catch (fehler) {
    console.warn(`[telemetrie] Messwerte aus: Aufbau des Exporters fehlgeschlagen (${String(Reflect.get(Object(fehler), "name"))})`);
    return KEINE_TELEMETRIE;
  }
}
