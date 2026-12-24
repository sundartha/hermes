/* Sprache der Website: Deutsch oder Englisch, unter derselben Adresse.
   Es gilt die gespeicherte Wahl, sonst die Sprache des Browsers: Deutsch für deutsche Browser, sonst Englisch.

   Die Seiten stehen auf Deutsch im HTML. Alle Texte beider Sprachen liegen in texte-de.js und texte-en.js, je Sprache eine Datei
   mit denselben Schlüsseln. Für Englisch tauscht dieses Skript die Texte aus, noch während die Seite lädt: Es steht im <head>
   und setzt jeden Text ein, sobald sein Element fertig gelesen ist; bis dahin bleibt das Element unsichtbar. So ist nie ein
   deutscher Text zu sehen, der gleich wechselt, und die Skripte am Seitenende finden schon die richtige Sprache vor.

   Marken im HTML:   data-i18n="schluessel"                   Inhalt des Elements
                     data-i18n-attr="aria-label:schluessel;…"  Attribute
                     data-href-en="legal-terms.html"           Verweis, der auf Englisch woandershin führt
                     data-lang="de" | "en"                     Knopf oder Verweis des Sprachumschalters
                     <html data-sprache="fest">                Seite, die es je Sprache als eigenes Dokument gibt (Rechtstexte):
                                                               Sie bleibt in ihrer Sprache, ihr Umschalter ist ein Verweis und merkt sich die Wahl
   Skripte holen ihre Texte mit HERMES_I18N.t('schluessel') oder, wenn sie Markup bauen, mit HERMES_I18N.html('schluessel');
   in den Skripten heißen die beiden kurz TX und TH. {name} im Text wird durch einen Wert ersetzt: TX('ruf.zitat', { satz: … }).
   Ein Text ist eine Zeichenkette oder eine Liste aus Zeichenketten und Stücken { tag, text, className, href }.

   Umschalten speichert die Wahl und lädt die Seite neu: Geschichte, Kundenbereich und Bestellkarte bauen ihre Texte beim Laden.
   Speicher, Marken und Textformat sind dieselben wie in der heutigen Website des Produkts (apps/web/src/lib/i18n.js, scripts/sprachwahl.js). */
(function () {
  'use strict';
  var STRINGS = window.HERMES_STRINGS || {}, KEY = 'hermes.lang.v2', SVG = 'http://www.w3.org/2000/svg';
  var doc = document.documentElement, basis = doc.lang === 'en' ? 'en' : 'de';   // die Sprache, in der die Seite im HTML steht

  function getLang() {
    var wahl = null;
    try { wahl = localStorage.getItem(KEY); } catch (_) {}
    if (wahl === 'de' || wahl === 'en') return wahl;
    return /^de\b/i.test(navigator.language || '') ? 'de' : 'en';
  }
  var lang = doc.getAttribute('data-sprache') === 'fest' ? basis : getLang();
  doc.lang = lang;

  function wert(key) {
    var w = STRINGS[lang];
    if (w && w[key] != null) return w[key];
    return STRINGS.en && STRINGS.en[key] != null ? STRINGS.en[key] : key;
  }
  function fuellen(s, werte) { return werte ? s.replace(/\{(\w+)\}/g, function (m, n) { return werte[n] != null ? werte[n] : m; }) : s; }
  function sicher(s) { return String(s).replace(/[&<>"]/g, function (z) { return '&#' + z.charCodeAt(0) + ';'; }); }

  /* Text ohne Markup; {name} wird durch werte.name ersetzt */
  function t(key, werte) {
    var w = wert(key);
    if (typeof w !== 'string') w = w.map(function (st) { return typeof st === 'string' ? st : st.text || ''; }).join('');
    return fuellen(w, werte);
  }
  /* derselbe Text als Markup, für Skripte, die HTML zusammensetzen */
  function html(key, werte) {
    var w = wert(key);
    return (typeof w === 'string' ? [w] : w).map(function (st) {
      if (typeof st === 'string') return sicher(fuellen(st, werte));
      return '<' + st.tag + (st.className ? ' class="' + sicher(st.className) + '"' : '') + (st.href ? ' href="' + sicher(st.href) + '"' : '') + '>' +
        (st.tag === 'br' ? '' : sicher(fuellen(st.text || '', werte)) + '</' + st.tag + '>');
    }).join('');
  }

  function setz(n) {
    var key = n.getAttribute('data-i18n'), paare = n.getAttribute('data-i18n-attr'), ziel = n.getAttribute('data-href-en');
    if (key && wert(key) !== key) {
      var w = wert(key);
      if (typeof w === 'string') n.textContent = w;
      else {
        while (n.firstChild) n.removeChild(n.firstChild);
        w.forEach(function (st) {
          if (typeof st === 'string') { n.appendChild(document.createTextNode(st)); return; }
          var e = n.namespaceURI === SVG ? document.createElementNS(SVG, st.tag) : document.createElement(st.tag);
          if (st.text) e.textContent = st.text;
          if (st.className) e.setAttribute('class', st.className);
          if (st.href) e.setAttribute('href', st.href);
          n.appendChild(e);
        });
      }
    }
    if (paare) paare.split(';').forEach(function (paar) {
      var i = paar.indexOf(':'), attr = paar.slice(0, i).trim(), k = paar.slice(i + 1).trim();
      if (attr && k && wert(k) !== k) n.setAttribute(attr, t(k));
    });
    if (ziel && lang === 'en') n.setAttribute('href', ziel);
    if (n._wartet) n.style.visibility = '';
  }

  /* Ein Element ist fertig gelesen, sobald nach ihm oder nach einem seiner Vorfahren schon etwas folgt. */
  function zu(n) {
    for (; n && n !== doc; n = n.parentNode) if (n.nextSibling) return true;
    return document.readyState !== 'loading';
  }
  var erledigt = [];
  function anwenden(wurzel, alle) {
    var liste = (wurzel || document).querySelectorAll('[data-i18n],[data-i18n-attr],[data-href-en]');
    for (var i = 0; i < liste.length; i++) {
      var n = liste[i];
      if (erledigt.indexOf(n) >= 0) continue;
      if (!(alle || zu(n))) { if (!n._wartet) { n._wartet = true; n.style.visibility = 'hidden'; } continue; }   // noch nicht fertig gelesen
      erledigt.push(n); setz(n);
    }
  }

  function setLang(neu) {
    neu = neu === 'de' ? 'de' : 'en';
    try { localStorage.setItem(KEY, neu); } catch (_) {}
    return neu;
  }
  function knoepfe() {
    [].forEach.call(document.querySelectorAll('[data-lang]'), function (k) {
      k.setAttribute('aria-pressed', String(k.getAttribute('data-lang') === lang));
      k.addEventListener('click', function () {
        var neu = setLang(k.getAttribute('data-lang'));
        if (k.tagName !== 'A' && neu !== lang) location.reload();   // ein Verweis führt selbst auf die Seite in der anderen Sprache
      });
    });
  }

  window.HERMES_I18N = { lang: lang, t: t, html: html, setLang: setLang,
    apply: function (wurzel) { if (lang !== basis) anwenden(wurzel, true); } };   // für Markup, das ein Skript später einsetzt

  if (lang !== basis) {
    anwenden();
    var waechter = window.MutationObserver ? new MutationObserver(function () { anwenden(); }) : null;
    if (waechter) waechter.observe(doc, { childList: true, subtree: true });
  }
  function bereit() {
    if (lang !== basis) { if (waechter) waechter.disconnect(); anwenden(document, true); }
    knoepfe();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bereit); else bereit();
})();
