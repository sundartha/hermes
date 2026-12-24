/* Das echte Gespräch mit Hermes im Browser. Diese Datei kennt kein Aussehen: Sie öffnet das Mikrofon, verbindet mit dem
   Website-Agenten bei ElevenLabs und meldet der Seite, was passiert. Desktop- und Handy-Seite können sie beide einbinden.

   Die einzige Einstellung: Steht hier die agentId, spricht Hermes wirklich. Leer = die Seite zeigt ihre stumme Vorschau.
   Die agentId ist kein Schlüssel. Wer sprechen darf, legt der Agent selbst fest (erlaubte Adressen, Gespräche pro Tag, Höchstdauer). */
window.HERMES_GESPRAECH = window.HERMES_GESPRAECH || {
  agentId: 'agent_7601mama9pk4ehjb8jbtzhg5vcps',   // Website-Agent „Hermes Website-Gespräch“ bei ElevenLabs
  hoechstens: 150,    // Sekunden je Gespräch; dieselbe Grenze steht im Agenten
  proTag: 3,          // Gespräche je Besucher und Tag in diesem Browser
  sprache: ''         // 'de' oder 'en'; leer = die Sprache der Seite (<html lang>). Der Agent hat für beide Begrüßung und Prompt
};

/* Aufruf:  var griff = HermesGespraech.starten({ verbunden, modus, satz, ende, fehler });
     verbunden()        die Leitung steht
     modus(spricht)     true = Hermes spricht, false = Hermes hört zu
     satz(text)         was Hermes gerade sagt, als Schrift
     ende()             Hermes hat aufgelegt oder die Zeit ist um
     fehler(satz)       es kam kein Gespräch zustande oder es riss ab; der Satz ist für den Besucher gedacht
   griff.auflegen()     beendet das Gespräch von der Seite aus (danach kommt keine Meldung mehr)
   griff.stumm(an)      Mikrofon aus oder an
   griff.pegel(hermes)  Lautstärke-Daten von Hermes (true) oder vom Mikrofon (false), sonst null
   Alle Meldungen kommen erst, nachdem starten() zurückgekehrt ist. */
window.HermesGespraech = (function () {
  'use strict';
  var E = window.HERMES_GESPRAECH;
  var SDK = 'https://cdn.jsdelivr.net/npm/@elevenlabs/client@1.44.1/+esm';   // wird erst nach dem Annehmen geladen
  var MERK = 'hermes-gespraeche';
  var SPRACHE = (E.sprache || document.documentElement.lang || 'de').slice(0, 2).toLowerCase() === 'en' ? 'en' : 'de';
  var SATZ = {
    de: {
      netz: 'Keine Verbindung zum Netz. Versuch es gleich noch einmal.',
      browser: 'In diesem Browser lässt sich das Mikrofon hier nicht nutzen.',
      keinMikro: 'Kein Mikrofon gefunden. Zum Sprechen braucht Hermes eines.',
      gesperrt: 'Das Mikrofon ist nicht freigegeben. Erlaube es im Browser und nimm noch einmal an.',
      mikro: 'Das Mikrofon lässt sich gerade nicht öffnen.',
      weg: 'Hermes ist gerade nicht erreichbar. Versuch es gleich noch einmal.',
      riss: 'Die Verbindung ist abgerissen. Nimm einfach noch einmal an.',
      genug: 'Für heute haben wir genug geplaudert. Verbinde deinen Assistenten, dann telefoniere ich für dich.'
    },
    en: {
      netz: 'No network connection. Please try again in a moment.',
      browser: 'This browser cannot use the microphone here.',
      keinMikro: 'No microphone found. Hermes needs one to talk to you.',
      gesperrt: 'The microphone is not allowed. Allow it in your browser and pick up again.',
      mikro: 'The microphone cannot be opened right now.',
      weg: 'Hermes cannot be reached right now. Please try again in a moment.',
      riss: 'The connection dropped. Just pick up again.',
      genug: 'That is enough chatting for today. Connect your assistant, and I will make calls for you.'
    }
  }[SPRACHE];

  /* Zähler je Besucher und Tag. Er bremst Dauergäste; die harte Grenze für alle zusammen sitzt im Agenten. */
  function heute() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function gezaehlt() {
    try { var m = JSON.parse(localStorage.getItem(MERK) || 'null'); return m && m.tag === heute() ? (+m.n || 0) : 0; } catch (_) { return 0; }
  }
  function zaehlen() { try { localStorage.setItem(MERK, JSON.stringify({ tag: heute(), n: gezaehlt() + 1 })); } catch (_) {} }

  /* Das Mikrofon gibt der Browser nur auf https und auf localhost frei. Überall sonst (z. B. Vorschau über eine Netzwerkadresse) bleibt es bei der stummen Vorschau. */
  function bereit() { return !!E.agentId && window.isSecureContext !== false; }

  function starten(h) {
    var aus = false, sitzung = null, uhr = 0;
    function melde(name, wert) { if (typeof h[name] === 'function') h[name](wert); }
    function schluss(art, satz) {
      if (aus) return;
      aus = true; clearTimeout(uhr);
      if (sitzung) { try { var p = sitzung.endSession(); if (p && p.catch) p.catch(function () {}); } catch (_) {} sitzung = null; }
      if (art === 'fehler') melde('fehler', satz); else if (art === 'ende') melde('ende');
    }

    Promise.resolve().then(function () {
      if (!bereit()) throw { satz: SATZ.weg };
      if (gezaehlt() >= E.proTag) throw { satz: SATZ.genug };
      if (navigator.onLine === false) throw { satz: SATZ.netz };
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw { satz: SATZ.browser };
      return navigator.mediaDevices.getUserMedia({ audio: true }).then(function (strom) {
        strom.getTracks().forEach(function (t) { t.stop(); });   // nur die Freigabe; das Gespräch öffnet das Mikrofon selbst
      }, function (err) {
        var n = err && err.name;
        throw { satz: n === 'NotFoundError' || n === 'OverconstrainedError' ? SATZ.keinMikro : n === 'NotAllowedError' || n === 'SecurityError' ? SATZ.gesperrt : SATZ.mikro };
      });
    }).then(function () {
      if (aus) return null;
      return import(SDK);
    }).then(function (m) {
      if (aus) return null;
      if (!m || !m.Conversation) throw new Error('SDK');
      return m.Conversation.startSession({
        agentId: E.agentId,
        connectionType: 'webrtc',
        overrides: SPRACHE === 'en' ? { agent: { language: 'en' } } : undefined,   // Deutsch ist die Grundsprache des Agenten
        onConnect: function () { if (aus) return; zaehlen(); melde('verbunden'); },
        onModeChange: function (d) { if (!aus) melde('modus', !!d && d.mode === 'speaking'); },
        onMessage: function (d) { if (!aus && d && (d.source === 'ai' || d.role === 'agent') && d.message) melde('satz', d.message); },
        onError: function () { schluss('fehler', SATZ.riss); },
        onDisconnect: function (d) { sitzung = null; if (d && d.reason === 'error') schluss('fehler', SATZ.riss); else schluss('ende'); }
      });
    }).then(function (c) {
      if (!c) return;
      if (aus) { try { c.endSession(); } catch (_) {} return; }
      sitzung = c;
      uhr = setTimeout(function () { schluss('ende'); }, E.hoechstens * 1000);   // zweite Sicherung neben der Grenze im Agenten
    }).catch(function (err) {
      schluss('fehler', (err && err.satz) || (navigator.onLine === false ? SATZ.netz : SATZ.weg));
    });

    return {
      auflegen: function () { schluss('still'); },
      stumm: function (an) { if (sitzung) { try { sitzung.setMicMuted(!!an); } catch (_) {} } },
      pegel: function (hermes) {
        if (!sitzung) return null;
        try { return hermes ? sitzung.getOutputByteFrequencyData() : sitzung.getInputByteFrequencyData(); } catch (_) { return null; }
      }
    };
  }

  return { bereit: bereit, starten: starten, sprache: SPRACHE };
})();
