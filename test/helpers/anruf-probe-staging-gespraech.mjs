import { LOCALES } from "../../src/i18n/locales.ts";

export const PROBE_START = Date.parse("2026-11-26T07:00:00.000Z");
export const PROBE_ZIEL = "+12722205602";
export const PROBE_AUFTRAGGEBER = "Probe GmbH";
export const GRUSS_EN = LOCALES.en.inboundEroeffnung(PROBE_AUFTRAGGEBER);
export const GRUSS_DE = LOCALES.de.inboundEroeffnung(PROBE_AUFTRAGGEBER);

const STIMMEN_META = Object.freeze({ "hermes/stimmen_anzahl": 1 });
const HERMES_NUMMER = "+12544670400";
const GEGEN_VERSATZ_MS = 2000;
const NACHLAUF_TAKTE = 2;

export const agentZeile = (text) => ({ role: "agent", text });
export const gegenseitenZeile = (text) => ({ role: "counterparty", text });

export const FRAGE = gegenseitenZeile("Hi, I have a quick question: are you open on Saturday?");
export const ANTWORT = agentZeile("Yes, we are open on Saturday morning.");
export const GEGEN_GESPRAECH = Object.freeze([agentZeile(GRUSS_EN), FRAGE, ANTWORT]);
export const AUS_GESPRAECH = Object.freeze([
  gegenseitenZeile("Yes, we are open on Saturday morning."),
  agentZeile("Thank you, goodbye."),
]);

const iso = (ms) => new Date(ms).toISOString();

function anrufStand(abweichung) {
  return {
    status: "completed",
    duration_s: 30,
    started_at: iso(PROBE_START),
    answered_at: iso(PROBE_START + 4000),
    last_transcript_lines: [],
    failure_reason: null,
    ...abweichung,
  };
}

const fensterNr = (liste, nummer) => liste[Math.min(nummer, liste.length - 1)] ?? [];

export function gespraechNachstellen({ aus = [AUS_GESPRAECH], gegen = [GEGEN_GESPRAECH], ende = {}, weitere = [] } = {}) {
  const takte = Math.max(aus.length, gegen.length) + NACHLAUF_TAKTE;
  const lesungen = new Map();
  const gelesen = [];
  const aufrufe = [];
  let platziert = 0;

  const zaehle = (id) => {
    const nummer = lesungen.get(id) ?? 0;
    lesungen.set(id, nummer + 1);
    return nummer;
  };
  const laeuft = (versuch) => versuch > 0 && (lesungen.get(`probe-${versuch}`) ?? 0) <= takte;
  const irgendeinerLaeuft = () => Array.from({ length: platziert }, (_x, index) => index + 1).some(laeuft);

  function gegenEintrag(versuch) {
    return {
      id: `gegen-${versuch}`,
      direction: "inbound",
      counterparty: HERMES_NUMMER,
      status: laeuft(versuch) ? "in_progress" : "completed",
      startedAt: iso(PROBE_START + GEGEN_VERSATZ_MS),
    };
  }

  function ausEintrag(versuch) {
    return {
      id: `probe-${versuch}`,
      direction: "outbound",
      counterparty: PROBE_ZIEL,
      status: laeuft(versuch) ? "in_progress" : "completed",
      startedAt: iso(PROBE_START),
    };
  }

  function ausStatus(callId) {
    const nummer = zaehle(callId);
    if (nummer >= takte) return { structuredContent: anrufStand(ende) };
    const lines = fensterNr(aus, nummer);
    return { structuredContent: anrufStand({ status: "in_progress", duration_s: nummer * 2, last_transcript_lines: lines }) };
  }

  function gegenStatus(callId, versuch) {
    const started_at = iso(PROBE_START + GEGEN_VERSATZ_MS);
    if (!laeuft(versuch)) return { structuredContent: anrufStand({ started_at }), _meta: STIMMEN_META };
    const lines = fensterNr(gegen, zaehle(callId));
    return { structuredContent: anrufStand({ status: "in_progress", started_at, last_transcript_lines: lines }), _meta: STIMMEN_META };
  }

  function weitererStatus(callId) {
    const eintrag = weitere.find((anruf) => anruf.id === callId);
    const offen = eintrag !== undefined && eintrag.status !== "completed";
    return {
      structuredContent: anrufStand({
        status: eintrag?.status ?? "completed",
        started_at: eintrag?.startedAt ?? iso(PROBE_START),
        last_transcript_lines: offen ? [...GEGEN_GESPRAECH] : [],
      }),
      _meta: STIMMEN_META,
    };
  }

  function status(callId) {
    const [art, versuchText] = callId.split("-");
    if (art === "probe") return ausStatus(callId);
    if (art === "gegen") return gegenStatus(callId, Number(versuchText));
    return weitererStatus(callId);
  }

  const werkzeuge = {
    get_agent_number: () => ({ structuredContent: { number: PROBE_ZIEL } }),
    list_calls: () => {
      const eigene = platziert === 0 ? [] : [gegenEintrag(platziert), ausEintrag(platziert)];
      return { structuredContent: { calls: [...eigene, ...weitere] } };
    },
    place_call: () => {
      platziert += 1;
      return { structuredContent: { call_id: `probe-${platziert}`, status: "dialing" } };
    },
    get_call_result: () => ({ structuredContent: { result_summary: "The caller asked about Saturday." } }),
    cancel_call: () => ({ structuredContent: {} }),
    get_call_status: ({ call_id }) => {
      gelesen.push({ callId: call_id, waehrendAnruf: irgendeinerLaeuft() });
      return status(call_id);
    },
  };

  return {
    antwort(name, argumente) {
      aufrufe.push({ name, argumente });
      const werkzeug = Object.hasOwn(werkzeuge, name) ? werkzeuge[name] : undefined;
      return werkzeug === undefined ? undefined : werkzeug(argumente ?? {});
    },
    gelesen,
    aufrufe,
  };
}
