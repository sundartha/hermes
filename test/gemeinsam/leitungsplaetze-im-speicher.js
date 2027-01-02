import { BEDARF, LEITUNGSPLATZ_ENTSCHEIDUNG, PLATZART, belegungAus, entscheideAus, ladeGrenzen } from "../../src/anrufe/eingang.ts";

export function makeLeitungsplaetze() {
  const zeilen = new Map();

  const entscheide = async (anfrage) => entscheideAus([...zeilen.values()], anfrage, await ladeGrenzen());

  function belegen({ callId, tenantId, weg }, richtung) {
    for (const anbieter of BEDARF[weg]) zeilen.set(`${callId}|${anbieter}`, { anbieter, callId, tenantId, richtung });
  }

  async function belegenAusgehend(anfrage) {
    const entscheidung = await entscheide(anfrage);
    if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.FREI) belegen(anfrage, PLATZART.AUSGEHEND);
    return { entscheidung };
  }

  const belegenEingehend = async (anfrage) => belegen(anfrage, PLATZART.EINGEHEND);

  function freigeben(callId) {
    for (const [schluessel, zeile] of zeilen) if (zeile.callId === callId) zeilen.delete(schluessel);
  }

  const belegung = async () => belegungAus([...zeilen.values()], await ladeGrenzen());

  async function belegteAnrufe(callIds) {
    const belegt = new Set([...zeilen.values()].map((zeile) => zeile.callId));
    return new Set(callIds.filter((callId) => belegt.has(callId)));
  }

  return { pruefenAusgehend: entscheide, belegenAusgehend, belegenEingehend, freigeben, belegung, belegteAnrufe };
}
