const TIPPRUHE_MS = 1000;

export function naechsterSchritt({ vollstaendig, schluessel, stand, anlass, nurNachKlick }) {
  if (!vollstaendig) return "gesperrt";
  if (stand?.schluessel === schluessel) {
    if (stand.ergebnis === "frei") return "frei";
    if (stand.ergebnis === "laeuft") return "wartet";
    return anlass === "klick" ? "fragen" : "gesperrt";
  }
  return nurNachKlick && anlass !== "klick" ? "gesperrt" : "fragen";
}

export function bereiteVorpruefungVor({ angaben, istVollstaendig, darfVonSelbstFragen, istGesperrt, frageServer, gibFrei, zeigeWarten, zeigeAblehnung, raeumeAblehnungAb, nurNachKlick }) {
  let stand = null;
  let tippruhe = null;
  let ablehnungSteht = false;
  let ersterKlickFehlt = nurNachKlick;

  const schluessel = () => JSON.stringify(angaben());

  function raeumeEigeneHinweiseAb() {
    zeigeWarten(false);
    if (ablehnungSteht) raeumeAblehnungAb();
    ablehnungSteht = false;
  }

  function schrittBei(anlass) {
    const schritt = naechsterSchritt({ vollstaendig: istVollstaendig(), schluessel: schluessel(), stand, anlass, nurNachKlick: ersterKlickFehlt });
    gibFrei(schritt === "frei");
    return schritt;
  }

  async function frage({ geklickt }) {
    raeumeEigeneHinweiseAb();
    zeigeWarten(geklickt);
    const anfrage = { schluessel: schluessel(), ergebnis: "laeuft", geklickt };
    stand = anfrage;
    const ablehnung = await frageServer(angaben());
    if (stand !== anfrage) return;
    zeigeWarten(false);
    const giltNoch = anfrage.schluessel === schluessel();
    const zeigen = Boolean(ablehnung) && giltNoch && !istGesperrt();
    if (!ablehnung && giltNoch) anfrage.ergebnis = "frei";
    else if (zeigen) anfrage.ergebnis = "abgelehnt";
    else stand = null;
    schrittBei("eingabe");
    if (!zeigen) return;
    ablehnungSteht = true;
    await zeigeAblehnung(ablehnung, { darfFokusSetzen: anfrage.geklickt });
  }

  function pruefe() {
    clearTimeout(tippruhe);
    if (schrittBei("eingabe") === "fragen" && darfVonSelbstFragen()) frage({ geklickt: false });
  }

  function beiKlick() {
    clearTimeout(tippruhe);
    ersterKlickFehlt = false;
    const schritt = schrittBei("klick");
    if (schritt === "fragen") frage({ geklickt: true });
    if (schritt !== "wartet") return;
    stand.geklickt = true;
    zeigeWarten(true);
  }

  function beimTippenDerEmail() {
    raeumeEigeneHinweiseAb();
    schrittBei("eingabe");
    clearTimeout(tippruhe);
    tippruhe = setTimeout(pruefe, TIPPRUHE_MS);
  }

  window.addEventListener("storage", pruefe);

  return {
    pruefe,
    beiKlick,
    beimTippenDerEmail,
    meldungenSindAbgeraeumt() {
      zeigeWarten(false);
      ablehnungSteht = false;
    },
    kaufAbgelehnt() {
      stand = { schluessel: schluessel(), ergebnis: "abgelehnt" };
      schrittBei("eingabe");
    },
    verwirf() {
      stand = null;
      clearTimeout(tippruhe);
      zeigeWarten(false);
      window.removeEventListener("storage", pruefe);
    },
  };
}
