/* Bühne: spielt die echten Hermes-Widgets (aus dem hermes-Repo gebaut) mit
   Beispieldaten ab. Die Seite übernimmt die Rolle des Chat-Programms (Host):
   sie beantwortet die MCP-UI-Nachrichten des Widgets und schiebt Anrufstände. */
(function () {
  "use strict";
  var DE = {
    "Hermes is calling.": "Hermes ruft an.",
    "Hermes is calling {name}.": "Hermes ruft {name} an.",
    "Hermes is on the call.": "Hermes telefoniert.",
    "Hermes is waiting for a free line.": "Hermes wartet auf eine freie Leitung.",
    "The call is done.": "Der Anruf ist erledigt.",
    "The call to {name} is done.": "Der Anruf bei {name} ist erledigt.",
    "Nobody picked up.": "Niemand hat abgenommen.",
    "The call was": "Der Anruf wurde",
    "cancelled.": "abgebrochen.",
    "Duration": "Dauer", "Reason": "Grund", "Result": "Ergebnis", "Assignment": "Auftrag",
    "Next step": "Nächster Schritt", "Next steps": "Nächste Schritte",
    "Appointment": "Termin", "Callback": "Rückruf", "Task": "Aufgabe", "Other": "Sonstiges",
    "Conversation": "Gespräch", "Other party": "Gegenseite", "Cancel call": "Anruf abbrechen",
    "Status": "Status", "No answer": "Keine Antwort", "Busy": "Besetzt",
    "Done, confirmed by the other side": "Erledigt, von der Gegenseite bestätigt",
    "Unconfirmed: nothing was confirmed": "Unbestätigt: nichts wurde zugesagt",
    "Not done": "Nicht erledigt",
    "Recent calls": "Letzte Anrufe", "Hermes handled": "Hermes hat", "recently.": "geführt.",
    "{n} calls": "{n} Anrufe", "{n} call": "{n} Anruf",
    "number 1": "einen", "number 2": "zwei", "number 3": "drei", "number 4": "vier", "number 5": "fünf",
    "Unknown number": "Unbekannte Nummer", "Outbound": "Ausgehend", "Inbound": "Eingehend",
    "Completed": "Erledigt", "Failed": "Fehlgeschlagen", "Cancelled": "Abgebrochen",
    "In call": "Im Gespräch", "Placing call": "Wählt",
    "Connecting": "Verbindet", "Live": "Live", "Call ended": "Beendet",
    "At this number, Hermes takes calls for you and places calls on your behalf.": "Unter dieser Nummer nimmt Hermes Anrufe für dich an und ruft in deinem Auftrag an."
  };
  var META = document.documentElement.lang === "en" ? { "hermes/locale": "en" } : { "hermes/locale": "de", "hermes/labels": DE };   // das Widget selbst ist englisch beschriftet

  function Buehne(iframe, opts) {
    this.iframe = iframe;
    this.scale = (opts && opts.scale) || 1;
    this.thema = /stein/.test(iframe.getAttribute("data-src") || "") ? "light" : "dark";
    iframe.style.colorScheme = this.thema;
    this.stand = null;      // aktueller Anrufstand (structuredContent)
    this.ergebnis = null;   // Ergebnis für get_call_result
    this.transkript = [];
    this.uhren = [];
    this.bereit = false;
    this.warte = [];
    var self = this;
    window.addEventListener("message", function (e) {
      if (!self.iframe.contentWindow || e.source !== self.iframe.contentWindow) return;
      self.empfange(e.data);
    });
  }
  Buehne.prototype.sende = function (n) {
    if (this.iframe.contentWindow) this.iframe.contentWindow.postMessage(n, "*");
  };
  Buehne.prototype.empfange = function (m) {
    if (!m || typeof m !== "object") return;
    if (m.method === "ui/initialize") {
      this.sende({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "hermes-website" }, hostContext: { theme: this.thema } } });
      return;
    }
    if (m.method === "ui/notifications/initialized") {
      this.bereit = true;
      var w = this.warte; this.warte = [];
      w.forEach(function (f) { f(); });
      return;
    }
    if (m.method === "ui/notifications/size-changed" && m.params) {
      var h = Math.ceil(m.params.height || 0);
      if (h > 0) {
        this.iframe.style.height = h + "px";
        if (this.iframe.parentNode) this.iframe.parentNode.style.height = Math.ceil(h * this.scale) + "px";
      }
      return;
    }
    if (m.method === "tools/call" && m.id != null) {
      var name = m.params && m.params.name;
      var sc = name === "get_call_result" ? this.ergebnis : this.stand;
      if (name === "cancel_call") sc = this.stand;
      var meta = Object.assign({}, META, {});
      if (!sc) { this.sende({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "noch kein Stand" } }); return; }
      this.sende({ jsonrpc: "2.0", id: m.id, result: { structuredContent: sc, _meta: meta, content: [] } });
    }
  };
  Buehne.prototype.schiebe = function (sc) {
    var self = this;
    sc = Object.assign({}, sc); delete sc.last_transcript_lines;
    var tu = function () {
      self.sende({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: sc, _meta: META, content: [] } });
    };
    if (this.bereit) tu(); else this.warte.push(tu);
  };
  Buehne.prototype.stopp = function () {
    this.uhren.forEach(clearTimeout); this.uhren = [];
  };
  /* Spielt einen Anruf ab.
     a = { nummer, name, auftrag, verbundenMs, gespraech:[{ms, role, text}], endeMs (fehlt: Anruf läuft weiter),
           ergebnis, zustand, naechster, sofortLive (startet im Gespräch), dauerS (angezeigte Enddauer) }
     Gesprächszeilen erreichen das Widget wie im Betrieb nur über seine eigene Abfrage (alle 5 s). */
  Buehne.prototype.anruf = function (a, fertig) {
    var self = this;
    this.stopp();
    this.bereit = false; this.warte = [];
    this.transkript = [];
    var basis = { call_id: "beispiel-" + Math.random().toString(36).slice(2, 8), to: a.nummer, recipient_name: a.name, objective: a.auftrag };
    var antwortIso = null, zeilen = (a.zeilenStart || []).slice(-2);
    var live = function () {
      return Object.assign({ status: "in_progress", answered_at: antwortIso, server_time: new Date().toISOString(), last_transcript_lines: zeilen }, basis);
    };
    if (a.sofortLive) {
      antwortIso = new Date(Date.now() - (a.bisherS || 0) * 1000).toISOString();
      this.stand = live();
    } else {
      this.stand = Object.assign({ status: "dialing" }, basis);
    }
    this.ergebnis = null;
    var lade = function () {
      self.iframe.removeEventListener("load", lade);
      self.schiebe(self.stand);
      var plan = function (ms, f) { self.uhren.push(setTimeout(f, ms)); };
      var v = a.sofortLive ? 0 : a.verbundenMs;
      if (!a.sofortLive) plan(v, function () {
        antwortIso = new Date().toISOString();
        self.stand = live();
        self.schiebe(self.stand);
      });
      (a.gespraech || []).forEach(function (z) {
        plan(v + z.ms, function () {
          zeilen = zeilen.concat([{ role: z.role, text: z.text }]).slice(-2);
          self.transkript.push({ role: z.role, text: z.text });
          self.stand = live();
        });
      });
      if (a.endeMs == null) return;
      plan(a.endeMs, function () {
        var dauer = a.dauerS != null ? a.dauerS : Math.round((a.endeMs - v) / 1000);
        self.stand = Object.assign({ status: "completed", duration_s: dauer }, basis);
        self.ergebnis = Object.assign({ status: "completed", duration_s: dauer, result_summary: a.ergebnis, objective_achieved: "yes", result_state: a.zustand || "done_confirmed" }, basis,
          a.naechster ? { next_step: a.naechster } : {});
        self.schiebe(self.stand);
        if (fertig) plan(600, fertig);
      });
    };
    this.iframe.addEventListener("load", lade);
    this.laden();
  };
  Buehne.prototype.laden = function () {
    var src = this.iframe.getAttribute("data-src");
    this.iframe.src = src + (src.indexOf("?") < 0 ? "?" : "&") + "r=" + Date.now();
  };
  /* Zeigt die echte Anrufliste mit Beispieleinträgen. */
  Buehne.prototype.liste = function (calls) {
    var self = this;
    this.bereit = false; this.warte = [];
    var lade = function () {
      self.iframe.removeEventListener("load", lade);
      self.schiebe({ calls: calls });
    };
    this.stopp();
    this.iframe.addEventListener("load", lade);
    this.laden();
  };
  /* Zeigt das echte Nummern-Widget mit einer Beispielnummer. */
  Buehne.prototype.nummer = function (nr) {
    var self = this;
    this.bereit = false; this.warte = [];
    var lade = function () {
      self.iframe.removeEventListener("load", lade);
      self.schiebe({ number: nr });
    };
    this.stopp();
    this.iframe.addEventListener("load", lade);
    this.laden();
  };
  window.HermesBuehne = Buehne;
})();
