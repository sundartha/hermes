import { makeAnrufstartAuftrag } from "../../src/elevenlabs/anrufstart-auftrag.ts";

const BEAUFTRAGT_MS = Date.parse("2026-11-17T10:00:00.000Z");
const WARTEFRIST_MS = 120_000;
const TOKEN = "token-ohne-datenbank";

const iso = (ms) => new Date(ms).toISOString();

const NORMALE_LAGE = Object.freeze({
  leitungFrei: [],
  sekundenSeitAuftrag: 0,
  startVersuchtVorS: null,
  gespraecheBeimAnbieter: [],
  startFehler: null,
  eingefroren: () => false,
  pausiert: () => false,
  abschaltend: () => false,
  anruf: {},
  anrufNachDemWarten: {},
});

export function anrufstartOhneDatenbank(abweichung = {}) {
  const lage = { ...NORMALE_LAGE, ...abweichung };
  const spur = [];
  const jetzt = { ms: BEAUFTRAGT_MS + lage.sekundenSeitAuftrag * 1000 };
  const gewartetS = () => (jetzt.ms - BEAUFTRAGT_MS) / 1000;
  const platzversuche = [...lage.leitungFrei];
  const speicher = {
    anruf: { id: "call_1", tenantId: "t_1", to: "+4915112340077", status: "active", startedAt: iso(BEAUFTRAGT_MS), ...lage.anruf },
    startVersucht: lage.startVersuchtVorS === null ? null : iso(jetzt.ms - lage.startVersuchtVorS * 1000),
  };
  const auftrag = makeAnrufstartAuftrag({
    store: {
      leseCall: async () => speicher.anruf && { ...speicher.anruf },
      anderesAnrufMitKonversation: async () => false,
      anrufstartMarker: {
        lies: async () => speicher.startVersucht,
        setze: async ({ jetztIso }) => {
          if (speicher.startVersucht) return false;
          speicher.startVersucht = jetztIso;
          spur.push("start-vermerkt");
          return true;
        },
      },
    },
    starte: async () => {
      spur.push("gewaehlt");
      if (lage.startFehler) throw lage.startFehler;
    },
    anbieterGespraeche: {
      liste: async () => {
        spur.push("beim-anbieter-nachgesehen");
        return { conversations: lage.gespraecheBeimAnbieter.map((id) => ({ conversation_id: id })), has_more: false };
      },
      hole: async () => ({ conversation_initiation_client_data: { dynamic_variables: { callee: speicher.anruf.to, tenant_token: TOKEN } } }),
    },
    haltAnrufStartFest: (_anruf, gespraech) => spur.push(`gespraech-gefunden:${gespraech}`),
    beendeStartUnklar: async () => spur.push("beendet:start-unklar"),
    sperren: {
      eingefroren: () => lage.eingefroren(gewartetS()),
      pausiert: () => lage.pausiert(gewartetS()),
      abgebrochen: ({ status }) => status !== "active",
      abschaltend: () => lage.abschaltend(spur),
    },
    platz: {
      belege: async () => {
        const frei = platzversuche.shift() ?? true;
        spur.push(frei ? "leitung-belegt" : "keine-leitung-frei");
        return frei;
      },
      beendeNachWartefrist: async () => spur.push("beendet:wartefrist"),
      warte: async (ms) => {
        spur.push(`gewartet:${ms}`);
        jetzt.ms += ms;
        speicher.anruf = lage.anrufNachDemWarten && { ...speicher.anruf, ...lage.anrufNachDemWarten };
      },
    },
    wartefristMs: WARTEFRIST_MS,
    beendeOhneWahl: async (_callId, grund) => spur.push(`beendet:${grund}`),
    armeTimer: () => spur.push("zeitgrenzen-gestellt"),
    mandantenToken: () => TOKEN,
    jetztMs: () => jetzt.ms,
  });
  return { spur, fuehreAus: () => auftrag({ payload: { callId: "call_1" } }) };
}
