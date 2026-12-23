const ABSCHLUSS = "src/anrufe/anruf-abschluss.ts";

export const ANRUFENDE_WOERTER = [
  ["anrufabschluss", /^terminateAndBillCall$/],
  ["ende-ohne-abrechnung", /^beendeOhneAbrechnung$/],
  ["ende-schritt", /^(endeSchreiben|beanspruchtesEnde|endeMitAnspruchWennMoeglich|persistEndWithReason|persistEndMitErgebnis)$/],
  ["anrufende-schreiber", /^(endCallRecord|setCallEndedAt|recordProviderCallResult)$/],
];

export const anrufendeEintraege = (speicherDateien) => [
  {
    name: "anrufabschluss",
    art: "benutzung",
    nurIn: [ABSCHLUSS],
    meldung:
      "Einen Anruf beendet und rechnet nur beendeAnruf aus src/anrufe/anruf-abschluss.ts ab; rufe diese Funktion auf, terminateAndBillCall reichst du höchstens unter demselben Namen durch.",
  },
  {
    name: "ende-ohne-abrechnung",
    nurIn: [ABSCHLUSS],
    meldung:
      "Ein Anrufende ohne Abrechnung schreibt nur der Abschluss-Eingang; rufe beendeAnruf aus src/anrufe/anruf-abschluss.ts ohne terminateAndBillCall auf.",
  },
  {
    name: "ende-schritt",
    nurIn: [ABSCHLUSS, "src/anrufe/call-termination.ts", "src/anrufe/ende-anspruch.ts"],
    meldung:
      "Ein Anrufende beschreibst du als Angabe an beendeAnruf aus src/anrufe/anruf-abschluss.ts; Ende-Schreiber und Ende-Anspruch nennen nur src/anrufe/anruf-abschluss.ts, src/anrufe/call-termination.ts und src/anrufe/ende-anspruch.ts.",
  },
  {
    name: "anrufende-schreiber",
    nurIn: [ABSCHLUSS, "src/store.js", ...speicherDateien],
    meldung:
      "endCallRecord, setCallEndedAt und recordProviderCallResult nennen außerhalb von src/store.js und src/store/ nur src/anrufe/anruf-abschluss.ts; rufe beendeAnruf oder ergebnisSchreiben von dort auf und beziehe den Speichertyp als Endespeicher von dort.",
  },
];

export const ANRUF_FELDER = new Set(["status", "endedAt", "summary"]);

export const ANRUF_FELDER_MELDUNG =
  "{{feld}} an einem Anruf schreibt nur {{eingang}}: setzeEnde oder setzeZusammenfassung von dort nutzen (ausserhalb der Speicherschicht über src/store.js oder src/anrufe/anruf-abschluss.ts). Ist das Objekt kein Anruf, braucht es in tools/eslint-rules/anrufende.js ein Paar aus Datei und Objektname mit seinem Begriff.";

export const ANRUF_FELDER_NUR_IN = {
  eingang: "src/store/anruf-ende.ts",
  ausnahmen: [
    { datei: "src/claude.js", objekt: "parsed", begriff: "geparste Modellantwort" },
    { datei: "src/llm/adapters/deepseek.ts", objekt: "Error", begriff: "Fehlerobjekt des Anbieters" },
    { datei: "src/mcp/anruf-lesen.ts", objekt: "entry", begriff: "Anzeige-Eintrag für die MCP-Ausgabe, kein gespeicherter Anruf" },
    { datei: "src/nummern/queue/adapters/memory/queue.ts", objekt: "job", begriff: "Auftrag der Warteschlange" },
    { datei: "src/store/mandant-sql.js", objekt: "tenant", begriff: "Mandant" },
    { datei: "src/store/pg.js", objekt: "present", begriff: "Mandant" },
    { datei: "src/store/pg.js", objekt: "raced", begriff: "Mandant" },
    { datei: "src/store/state-ops.js", objekt: "consult", begriff: "Rückfrage" },
    { datei: "src/store/zustand/listen.js", objekt: "match", begriff: "Newsletter-Empfänger eines Mandanten" },
    { datei: "src/store/zustand/nummern.ts", objekt: "number", begriff: "Nummer" },
    { datei: "src/store/zustand/nummern.ts", objekt: "job", begriff: "Bereitstellungsauftrag" },
  ],
};
