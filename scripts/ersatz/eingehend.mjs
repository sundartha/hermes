import { randomUUID } from "node:crypto";

import { HOECHSTENS_EINTRAEGE, HTTP_OK, jsonVon, pfadMitAbfrage, sendeAnHermesMitText, stelleZu } from "./hilfe.mjs";

const EINGANG_PFAD = "/voice/incoming";
const STATUS_PFAD = "/voice/status";
const BINDUNG_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";
const BINDUNGS_KOPF = "X-Hermes-Call-Binding";
const FORMULAR = "application/x-www-form-urlencoded";
const KONVERSATION_VORSATZ = "conv_in_";
const BEHALTEN_MS = 600_000;
const MS_JE_SEKUNDE = 1000;
const LESE_FRIST_MS = 1500;
const KONTO_SID = "ersatz_konto";
const VERBINDUNGS_ID = "ersatz_verbindung";
const MELDUNGS_QUELLE = "call-progress-events";
const KOSTEN_QUELLE = "call-cost-events";
const KOSTEN_USD = Object.freeze({ anrufer: "0.0052", el: "0.0014" });
const ENTITAETEN = Object.freeze({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" });

const entschluessle = (text) => text.replace(/&(?:amp|lt|gt|quot|apos);/g, (treffer) => ENTITAETEN[treffer]);
const innen = (treffer) => (treffer ? entschluessle(treffer[1].trim()) : null);

export function liesTexml(xml) {
  const sip = /<Sip\b([^>]*)>([\s\S]*?)<\/Sip>/.exec(xml);
  const adresse = sip ? entschluessle(sip[2].trim()) : null;
  return {
    dial: /<Dial\b/.test(xml) && sip !== null,
    token: adresse ? new URLSearchParams(adresse.split("?")[1] ?? "").get(BINDUNGS_KOPF) : null,
    rueckruf: sip ? innen(/\bstatusCallback="([^"]*)"/.exec(sip[1])) : null,
    umleitung: innen(/<Redirect\b[^>]*>([\s\S]*?)<\/Redirect>/.exec(xml)),
  };
}

function statusFelder(anruf, status) {
  const folgeNummer = anruf.folgeNummer;
  Object.assign(anruf, { folgeNummer: folgeNummer + 1 });
  return {
    AccountSid: KONTO_SID,
    CallSid: anruf.sid,
    CallSidLegacy: `${anruf.sid}_legacy`,
    CallStatus: status,
    CallbackSource: MELDUNGS_QUELLE,
    CallInitiatedAt: new Date(anruf.beginn).toISOString(),
    ConnectionId: VERBINDUNGS_ID,
    From: anruf.von,
    To: anruf.an,
    SequenceNumber: String(folgeNummer),
    Timestamp: new Date().toISOString(),
  };
}

const kostenFelder = (anruf) => ({
  ...statusFelder(anruf, "completed"),
  CallbackSource: KOSTEN_QUELLE,
  [`CallCost[${anruf.sid}]`]: KOSTEN_USD.anrufer,
  ...(anruf.elVerbunden ? { [`CallCost[${anruf.sid}_el]`]: KOSTEN_USD.el } : {}),
});

export function erzeugeEingehend({ umgebung, hermes, elevenlabs, sendeSigniert }) {
  const anrufe = new Map();
  const melde = (fehler) => console.error("[ersatz] eingehend:", fehler.message);
  const sendeFormular = (pfad, felder) => sendeSigniert(pfad, new URLSearchParams(felder).toString(), FORMULAR);

  async function beende(anruf) {
    if (anruf.beendetUm) return;
    Object.assign(anruf, { beendetUm: Date.now() });
    clearTimeout(anruf.timer);
    if (anruf.konversation) {
      elevenlabs.beende(anruf.konversation);
      await elevenlabs.warteAufLesung(anruf.konversation, LESE_FRIST_MS);
    }
    const sekunden = Math.max(0, Math.round((anruf.beendetUm - anruf.beginn) / MS_JE_SEKUNDE));
    setTimeout(() => anrufe.delete(anruf.sid), BEHALTEN_MS).unref();
    const felder = { ...statusFelder(anruf, "completed"), CallDuration: String(sekunden) };
    await stelleZu(() => sendeFormular(STATUS_PFAD, felder)).catch(melde);
    const kosten = kostenFelder(anruf);
    await stelleZu(() => sendeFormular(STATUS_PFAD, kosten));
  }

  async function binde(anruf, token) {
    Object.assign(anruf, { konversation: `${KONVERSATION_VORSATZ}${anruf.sid}` });
    elevenlabs.starteGespraech(anruf.konversation);
    const roh = JSON.stringify({
      agent_id: umgebung.ELEVENLABS_AGENT_ID,
      conversation_id: anruf.konversation,
      called_number: anruf.an,
      sip_headers: { [BINDUNGS_KOPF]: token },
    });
    const kopf = { "content-type": "application/json", [INIT_TOKEN_KOPF]: umgebung.ELEVENLABS_INIT_WEBHOOK_TOKEN ?? "" };
    const { status, text } = await sendeAnHermesMitText(hermes, { pfad: BINDUNG_PFAD, kopf, roh });
    if (status === HTTP_OK) {
      elevenlabs.setzeVariablen(anruf.konversation, jsonVon(text).dynamic_variables);
      return true;
    }
    console.error(`[ersatz] Bindung fuer ${anruf.sid} mit ${status} abgelehnt`);
    elevenlabs.verwirf(anruf.konversation);
    Object.assign(anruf, { konversation: null });
    return false;
  }

  async function folgeUmleitung(anruf, umleitung) {
    if (anruf.beendetUm) return undefined;
    if (umleitung) await sendeFormular(pfadMitAbfrage(umleitung), { CallSid: anruf.sid, CallStatus: "in-progress" });
    return beende(anruf);
  }

  async function ablauf(anruf) {
    const eingang = await sendeFormular(EINGANG_PFAD, { CallSid: anruf.sid, From: anruf.von, To: anruf.an, CallStatus: "ringing", Direction: "inbound" });
    const plan = liesTexml(eingang.text);
    if (anruf.beendetUm || eingang.status !== HTTP_OK || !plan.dial || !plan.token || !plan.rueckruf) return beende(anruf);
    Object.assign(anruf, { elVerbunden: true });
    const angenommen = await sendeFormular(pfadMitAbfrage(plan.rueckruf), statusFelder(anruf, "in-progress"));
    if (anruf.beendetUm) return undefined;
    if (angenommen.status !== HTTP_OK) {
      console.error(`[ersatz] Annahme des EL-Beins fuer ${anruf.sid} mit ${angenommen.status} abgelehnt`);
      return beende(anruf);
    }
    if (!(await binde(anruf, plan.token))) return folgeUmleitung(anruf, plan.umleitung);
    if (!anruf.beendetUm) Object.assign(anruf, { timer: setTimeout(() => beende(anruf).catch(melde), anruf.dauerMs) });
    return undefined;
  }

  return {
    starte({ from, to }) {
      if ([...anrufe.values()].filter((kandidat) => !kandidat.beendetUm).length >= HOECHSTENS_EINTRAEGE) return null;
      const anruf = { sid: `CA${randomUUID().replaceAll("-", "")}`, von: from, an: to, beginn: Date.now(), beendetUm: null, elVerbunden: false, folgeNummer: 0, dauerMs: elevenlabs.dauerFuerGespraech(from) };
      anrufe.set(anruf.sid, anruf);
      ablauf(anruf).catch((fehler) => {
        melde(fehler);
        beende(anruf).catch(melde);
      });
      return anruf.sid;
    },
    finde: (sid) => anrufe.get(sid),
    aktualisiere(sid, formular) {
      const anruf = anrufe.get(sid);
      if (!anruf || anruf.beendetUm) return;
      const ende = async () => {
        clearTimeout(anruf.timer);
        if (formular.Url) await sendeFormular(pfadMitAbfrage(formular.Url), { CallSid: sid, CallStatus: "in-progress" });
        await beende(anruf);
      };
      if (formular.Url || formular.Status === "completed") ende().catch((fehler) => (melde(fehler), beende(anruf).catch(melde)));
    },
    beendeKonversation(konversation) {
      const anruf = [...anrufe.values()].find((kandidat) => kandidat.konversation === konversation);
      if (anruf) beende(anruf).catch(melde);
    },
  };
}
