# Anruf platzieren

## Unterfunktionen

- Anruf auslösen (`place_call`): Hermes prüft Ziel und Auftrag und startet das Gespräch über ElevenLabs, ohne Bestätigungsschritt. Die Antwort nennt, wie viele Paketminuten jede Gesprächsminute verbraucht (`plan_minutes_per_call_minute`) und wie viele Minuten das Gespräch höchstens dauern kann (`max_call_minutes`). Verbraucht eine Gesprächsminute mehr als eine Paketminute, steht ein Satz dabei, den der Assistent dem Kunden weitergibt. Reichen die Restminuten nicht für eine Gesprächsminute, startet kein Anruf, und die Ablehnung nennt den Verbrauch je Gesprächsminute und die Restminuten.
- Stand und Ergebnis lesen (`get_call_status`, `list_calls`, `get_call_result`, Route `GET /api/calls/:id`).
- Anruf abbrechen (`cancel_call`).

## Wie ein Nutzer hinkommt

Der Agent des Kunden ruft über MCP (`POST /mcp`) `place_call` auf. Danach fragt der Agent den Stand ab, bis der Anruf endet, und liest das Ergebnis.

## Steuerung mit hermes-ctl

`bestaetigen` spielt die Hermes-Karte: Es ruft `prepare_call`, nimmt den Code aus `_meta` und ruft `place_call`. `anbieter elevenlabs-ende` lässt die ElevenLabs-Attrappe das Gespräch beenden; `zustand --warten-auf completed` wartet, bis Hermes das Ende abgeholt hat.

```json rezept
{
  "flaechen": [
    "place_call",
    "get_call_status",
    "list_calls",
    "get_call_result",
    "cancel_call",
    "POST /mcp",
    "GET /api/calls/:id"
  ],
  "schritte": [
    {
      "befehl": ["bestaetigen", { "to": "+4915112345678", "objective": "Termin für Donnerstag vereinbaren", "opening_sentence": "Ich rufe an, um einen Termin für Donnerstag zu vereinbaren." }],
      "merke": "anruf",
      "erwarte": [
        { "pfad": "call_id", "typ": "string" },
        { "pfad": "status", "gleich": "active" }
      ]
    },
    {
      "befehl": ["werkzeug", "get_call_status", { "call_id": "{{anruf.call_id}}", "language": "de" }],
      "erwarte": [
        { "pfad": "ergebnis.call_id", "gleich": "{{anruf.call_id}}" },
        { "pfad": "ergebnis.status", "gleich": "in_progress" }
      ]
    },
    {
      "befehl": ["werkzeug", "list_calls", { "language": "de" }],
      "erwarte": [
        { "pfad": "ergebnis.calls.0.id", "gleich": "{{anruf.call_id}}" },
        { "pfad": "ergebnis.calls.0.counterparty", "gleich": "+4915112345678" }
      ]
    },
    {
      "befehl": ["anbieter", "elevenlabs-ende", { "call_id": "{{anruf.call_id}}", "zusammenfassung": "Termin am Donnerstag um 15 Uhr vereinbart." }],
      "erwarte": [{ "pfad": "anbieter_status", "gleich": "done" }]
    },
    {
      "befehl": ["zustand", "{{anruf.call_id}}", "--warten-auf", "completed"],
      "erwarte": [{ "pfad": "status", "gleich": "completed" }]
    },
    {
      "befehl": ["werkzeug", "get_call_result", { "call_id": "{{anruf.call_id}}", "language": "de" }],
      "erwarte": [{ "pfad": "ergebnis.result_summary", "gleich": "Termin am Donnerstag um 15 Uhr vereinbart." }]
    },
    {
      "befehl": ["bestaetigen", { "to": "+4915112345679", "objective": "Lieferstand der Bestellung erfragen", "opening_sentence": "Ich rufe an, um den Lieferstand der Bestellung zu erfragen." }],
      "merke": "abbruch",
      "erwarte": [{ "pfad": "status", "gleich": "active" }]
    },
    {
      "befehl": ["werkzeug", "cancel_call", { "call_id": "{{abbruch.call_id}}" }],
      "erwarte": [{ "pfad": "ergebnis.0.text", "enthaelt": "\"status\": \"cancelled\"" }]
    },
    {
      "befehl": ["zustand", "{{abbruch.call_id}}"],
      "erwarte": [{ "pfad": "status", "gleich": "cancelled" }]
    }
  ]
}
```

## Stolperfallen

- Ein Kundenanruf startet nur, wenn für das Ziel ein Preis in der Preisliste von Telnyx steht. Fehlt er, lehnt Hermes mit `kein_preis` ab. Ist die ganze Liste leer oder nicht lesbar, lehnt Hermes mit `gate_error` ab, und der Betreiber bekommt die Meldung `preisliste:anruf`. Der stündliche Lauf meldet sie als behoben, sobald wieder Preise lesbar sind. Das Betreiberkonto braucht keinen Preis.
- Zwei Anrufe mit gleichem `objective` an dieselbe Nummer weist Hermes als Doppelung ab; jedes Rezept nimmt je Anruf einen eigenen Auftrag.
- Einen Post-Call-Webhook von ElevenLabs gibt es nicht; Hermes fragt den Konversationsstatus ab. Ohne `anbieter elevenlabs-ende` bleibt der Anruf aktiv.
- `cancel_call` antwortet mit Text, der JSON enthält; der Status steht deshalb in `ergebnis.0.text`.
