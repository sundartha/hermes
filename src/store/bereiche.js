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
