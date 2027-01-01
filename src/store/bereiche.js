import { aktiveKundenOhneNummer, mandantenMitHaengenderNummer } from "./zustand/nummern.ts";

function ausfallBereich(speicher) {
  const ueberSql = (name) => async (...eingabe) => {
    const sql = speicher.ausfallSql?.();
    if (!sql?.[name]) throw new Error(`Ausfall-Marken brauchen die Datenbank: ${name} ohne ausfallSql`);
    return sql[name](...eingabe);
  };
  return {
    sendeplatzReserviert: ueberSql("sendeplatzReserviert"),
    sendeplatzReservieren: ueberSql("sendeplatzReservieren"),
    urteilClaimen: ueberSql("urteilClaimen"),
    alarmVersendet: ueberSql("alarmVersendet"),
    notizClaimen: ueberSql("notizClaimen"),
    markerSchliessen: ueberSql("markerSchliessen"),
    holdEskalationClaimen: ueberSql("holdEskalationClaimen"),
    selbsttestClaimen: ueberSql("selbsttestClaimen"),
    beanspruchMarker: ueberSql("beanspruchMarker"),
    offeneMarkerSchliessen: ueberSql("offeneMarkerSchliessen"),
    offenerMarker: ueberSql("offenerMarker"),
    anrufeImFenster: ueberSql("anrufeImFenster"),
    offeneMarkerListe: ueberSql("offeneMarkerListe"),
  };
}

async function ladeFremdeOffeneAuftraege(speicher, sql, eigene) {
  const fremde = (await sql.offene()).filter(({ instanz }) => instanz !== eigene);
  if (fremde.length === 0) return { tenants: [], kandidaten: [] };
  const tenants = await speicher.mandantenSperren({ ids: [...new Set(fremde.map(({ job }) => job.tenantId))] });
  const vorhanden = new Set(tenants.map(({ id }) => id));
  return { tenants, kandidaten: fremde.filter(({ job }) => vorhanden.has(job.tenantId)) };
}

async function uebernimmAuftrag(speicher, sql, eingabe) {
  return Boolean(await sql.auftragUebernommen(eingabe));
}

async function mandantDerNummer(speicher, numberId) {
  return (await speicher.alleNummern()).find((nummer) => nummer.id === numberId)?.tenantId ?? null;
}

async function kaufstand(speicher, { numberId, tenantId, idempotencyKey }) {
  const mandant = tenantId ?? (await mandantDerNummer(speicher, numberId));
  if (!mandant) return { number: null, job: null };
  if (!(await speicher.ensureTenant(mandant))) throw new Error(`Kaufstand nicht lesbar: tenant=${mandant}`);
  const bild = await speicher.nummernbildVon(mandant);
  const number = bild.numbers.find((nummer) => nummer.id === numberId) ?? null;
  const job = bild.provisioningJobs.find((auftrag) => auftrag.idempotencyKey === idempotencyKey) ?? null;
  return { number, job };
}

const kaufSchritt = (speicher, name, eingabe) => speicher.nummernkaufSql()[name](eingabe);

async function legeAuftragAn(speicher, eingabe) {
  if (!speicher.nummernSql?.() || !(await speicher.ensureTenant(eingabe.tenantId)))
    throw new Error(`Auftrag nicht anlegbar: tenant=${eingabe.tenantId}`);
  return speicher.nummernSql().auftragAnlegen(eingabe);
}

async function auftragMarkieren(speicher, eingabe) {
  return speicher.nummernSql().auftragMarkieren(eingabe);
}

function nummernkaufBereich(speicher) {
  return {
    kaufstand: async (eingabe) => kaufstand(speicher, eingabe),
    auftragMarkieren: async (eingabe) => auftragMarkieren(speicher, eingabe),
    kaufBeanspruchen: async (eingabe) => speicher.nummernkaufSql().beanspruchen(eingabe),
    kaufFreigeben: async (eingabe) => speicher.nummernkaufSql().freigeben(eingabe),
    preisMerken: async (eingabe) => kaufSchritt(speicher, "preisMerken", eingabe),
    nummerAktivieren: async (eingabe) => kaufSchritt(speicher, "nummerAktivieren", eingabe),
    nummerScheitern: async (eingabe) => kaufSchritt(speicher, "nummerScheitern", eingabe),
    registrierungEintragen: async (eingabe) => speicher.registrierungEintragen(eingabe),
    trunkBelegSetzen: async (eingabe) => speicher.trunkBelegSetzen(eingabe),
    mandantenMitHaengenderNummer: async () => mandantenMitHaengenderNummer({ tenants: await speicher.mandantenSperren(), numbers: await speicher.alleNummern() }),
    aktiveKundenOhneNummer: async () => aktiveKundenOhneNummer({ tenants: await speicher.mandantenSperren(), numbers: await speicher.alleNummern() }),
    bekannteNummern: async () => speicher.nummernSql?.()?.bekannte() ?? null,
    kaufbild: async (tenantId) => speicher.kaufbild(tenantId),
    nummernbild: async (tenantId) => speicher.nummernbildVon(tenantId),
    legeNummerAn: async (eingabe) => speicher.nummernSql().nummerAnlegen(eingabe),
    meldeKundenAn: async (eingabe) => speicher.nummernSql().anmeldungEintragen(eingabe),
    legeAuftragAn: async (eingabe) => legeAuftragAn(speicher, eingabe),
    ladeFremdeOffeneAuftraege: async (eigene) => ladeFremdeOffeneAuftraege(speicher, speicher.nummernSql(), eigene),
    uebernimmAuftrag: async (eingabe) => uebernimmAuftrag(speicher, speicher.nummernSql(), eingabe),
  };
}

function auszugFuerZustandVon(speicher) {
  return async (tenantId, limit) => speicher.anrufeFuerAnsicht(tenantId, { hoechstens: limit });
}

function anzahlAnrufeSeitVon(speicher) {
  return async (tenantId, seitIso) => speicher.zaehleAnrufeSeit(tenantId, seitIso);
}

export function speicherBereiche(speicher) {
  return {
    gespraech: {
      getCall: async (callId) => speicher.leseCall(callId),
    },
    recherche: {
      finishCallLookup: async (callId, laufnummer, eingabe) =>
        speicher.finishCallLookup(callId, laufnummer, eingabe),
    },

    nummernkauf: nummernkaufBereich(speicher),

    zustandAnrufe: { auszugFuerZustand: auszugFuerZustandVon(speicher), anzahlSeit: anzahlAnrufeSeitVon(speicher) },

    rueckfrage: {
      ackConsult: async (callId, eingabe) => speicher.ackConsult(callId, eingabe),
      answerConsult: async (callId, eingabe) => speicher.answerConsult(callId, eingabe),
      emitConsult: async (callId, fragen) => speicher.emitConsult(callId, fragen),
      noteConsultPoll: async (callId) => speicher.noteConsultPoll(callId),
      markConsultAskDelivered: async (callId, eventId) =>
        speicher.markConsultAskDelivered(callId, eventId),
      takeLateOpeningAnswer: async (callId) => speicher.takeLateOpeningAnswer(callId),
      takeOpeningAnswerOrWait: async (callId) => speicher.takeOpeningAnswerOrWait(callId),
      timeOutStagedConsult: async (callId, eingabe) =>
        speicher.timeOutStagedConsult(callId, eingabe),
    },
    rueckfrageAbschluss: {
      zustellungSchreiben: async (...args) => speicher.zustellungSchreiben(...args),
      verwaisteSchliessen: async (callId) => speicher.expireOpenConsults(callId),
    },

    posteingang: {
      addActionItem: async (callId, text, art) => speicher.addActionItem(callId, text, art),
      takeInboxEntries: async (tenantId, optionen) => speicher.takeInboxEntries(tenantId, optionen),

      markInboxEntry: async (callId, qualifiziert) => speicher.markInboxEntry(callId, qualifiziert),
    },

    ausfall: ausfallBereich(speicher),
  };
}
