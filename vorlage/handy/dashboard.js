/* Hermes-Dashboard, Entwurf (Desktop und Handy; unter 1100 px öffnen Anruf und Verbinden als Blatt von unten).
   Statisch, ohne Framework. Die Beispieldaten unten folgen den Feldern des echten Produkts
   (Anruf: direction, status, to/from, goal, summary, startedAt/endedAt, transcript[{role,text,at}],
   Ergebniskarte: outcome, counterparty_commitments, open_points, next_step;
   Kontingent: includedMinutes/remainingMinutes; Abo: currentPeriodEnd; privateNumber).
   Zwei Felder gibt es dort so noch nicht und sind hier Annahme: "name" (im Produkt steht nur die Nummer)
   und "anliegen" (ein Satz zu einem eingehenden Anruf).
   Bewusst nicht gezeigt: ein Urteil über den Anruf („Erledigt“, „offen“ …). Die Liste nennt nur Richtung,
   Name, Anliegen und Zeitpunkt; open_points steht in den Daten, wird aber nicht angezeigt. */
(function () {
  'use strict';
  var TX = window.HERMES_I18N.t;                                          // Texte in der gewählten Sprache (sprache.js)
  var ORT = document.documentElement.lang === 'en' ? 'en-US' : 'de-DE';   // danach richten sich Datum, Uhrzeit und Beträge

  /* ───────── Beispieldaten: ihre Texte stehen als „demo.…“ in den Textdateien, damit der Entwurf in beiden Sprachen
     vollständig ist; im Betrieb kommen sie vom Server ───────── */
  var JETZT = new Date();
  function vor(minuten) { return new Date(JETZT.getTime() - minuten * 60000).toISOString(); }
  function periodenEnde() {              // nächster 14. als Abrechnungstag
    var d = new Date(JETZT.getFullYear(), JETZT.getMonth(), 14);
    if (d <= JETZT) d = new Date(JETZT.getFullYear(), JETZT.getMonth() + 1, 14);
    return Math.round(d.getTime() / 1000);
  }

  var TARIFE = {                         // aus src/plans.ts (PLAN_CATALOG)
    starter: { slug: 'starter', name: 'Starter', amountCents: 499, includedMinutes: 30 },
    business: { slug: 'business', name: 'Pro', amountCents: 999, includedMinutes: 120 }
  };

  var KONTO = {
    owner: 'Gaius',
    email: 'gaius@spqr.example',
    agentNumber: '+493023125044',
    plan: TARIFE.business,
    quota: { includedMinutes: 120, remainingMinutes: 73 },
    subscription: { zustand: 'aktiv', cancelAtPeriodEnd: false, currentPeriodEnd: periodenEnde() },
    privateNumber: null
  };

  /* Zustände zum Ansehen im Entwurf: dashboard.html?stand=starter | leer | gekuendigt | offen | ohne (ohne Angabe: Pro).
     "zustand" trägt die Werte des Produkts (aktiv, zahlung_offen, ohne_abo). */
  (function () {
    var s = new URLSearchParams(location.search).get('stand'), abo = KONTO.subscription;
    if (s === 'starter' || s === 'leer') { KONTO.plan = TARIFE.starter; KONTO.quota = { includedMinutes: 30, remainingMinutes: s === 'leer' ? 0 : 11 }; }
    if (s === 'gekuendigt') abo.cancelAtPeriodEnd = true;
    if (s === 'offen') abo.zustand = 'zahlung_offen';
    if (s === 'ohne') { abo.zustand = 'ohne_abo'; KONTO.agentNumber = null; KONTO.plan = null; KONTO.quota = null; }
  })();

  var ANRUFE = KONTO.subscription.zustand === 'ohne_abo' ? [] : [
    {
      id: 'c8', direction: 'outbound', status: 'completed', name: 'Trattoria Da Lucullus', to: '+493023125117',
      goal: TX('demo.c8.ziel'),
      startedAt: vor(148), minuten: 4,
      outcome: TX('demo.c8.ergebnis'),
      summary: TX('demo.c8.bericht'),
      counterparty_commitments: [TX('demo.c8.zusage1'), TX('demo.c8.zusage2')],
      open_points: [],
      next_step: TX('demo.c8.schritt'),
      transcript: [
        { role: 'counterparty', text: TX('demo.c8.t1') },
        { role: 'agent', text: TX('demo.c8.t2') },
        { role: 'counterparty', text: TX('demo.c8.t3') },
        { role: 'agent', text: TX('demo.c8.t4') },
        { role: 'counterparty', text: TX('demo.c8.t5') },
        { role: 'agent', text: TX('demo.c8.t6') },
        { role: 'counterparty', text: TX('demo.c8.t7') }
      ]
    },
    {
      id: 'c7', direction: 'inbound', status: 'completed', name: 'Brutus', from: '+493023125315',
      goal: '', anliegen: TX('demo.c7.anliegen'),
      startedAt: vor(322), minuten: 2,
      outcome: TX('demo.c7.ergebnis'),
      summary: TX('demo.c7.bericht'),
      counterparty_commitments: [TX('demo.c7.zusage1')],
      open_points: [TX('demo.c7.offen1'), TX('demo.c7.offen2')],
      next_step: TX('demo.c7.schritt'),
      transcript: [
        { role: 'agent', text: TX('demo.c7.t1') },
        { role: 'counterparty', text: TX('demo.c7.t2') },
        { role: 'agent', text: TX('demo.c7.t3') },
        { role: 'counterparty', text: TX('demo.c7.t4') },
        { role: 'agent', text: TX('demo.c7.t5') }
      ]
    },
    {
      id: 'c6', direction: 'outbound', status: 'completed', name: TX('demo.c6.name'), to: '+493023125400',
      goal: TX('demo.c6.ziel'),
      startedAt: vor(1404), minuten: 15,
      outcome: TX('demo.c6.ergebnis'),
      summary: TX('demo.c6.bericht'),
      counterparty_commitments: [TX('demo.c6.zusage1'), TX('demo.c6.zusage2')],
      open_points: [],
      next_step: TX('demo.c6.schritt'),
      transcript: []
    },
    {
      id: 'c5', direction: 'outbound', status: 'completed', name: TX('demo.c5.name'), to: '+493023125208',
      goal: TX('demo.c5.ziel'),
      startedAt: vor(1870), minuten: 3,
      outcome: TX('demo.c5.ergebnis'),
      summary: TX('demo.c5.bericht'),
      counterparty_commitments: [TX('demo.c5.zusage1')],
      open_points: [],
      next_step: TX('demo.c5.schritt'),
      transcript: []
    },
    {
      id: 'c4', direction: 'outbound', status: 'failed', name: TX('demo.c4.name'), to: '+493023125561',
      goal: TX('demo.c4.ziel'),
      startedAt: vor(3100), minuten: 0,
      outcome: TX('demo.c4.ergebnis'),
      summary: TX('demo.c4.bericht'),
      counterparty_commitments: [],
      open_points: [TX('demo.c4.offen1')],
      next_step: TX('demo.c4.schritt'),
      transcript: []
    },
    {
      id: 'c3', direction: 'inbound', status: 'completed', name: TX('demo.c3.name'), from: '+493023125730',
      goal: '', anliegen: TX('demo.c3.anliegen'),
      startedAt: vor(5890), minuten: 12,
      outcome: TX('demo.c3.ergebnis'),
      summary: TX('demo.c3.bericht'),
      counterparty_commitments: [],
      open_points: [TX('demo.c3.offen1')],
      next_step: TX('demo.c3.schritt'),
      transcript: []
    },
    {
      id: 'c2', direction: 'outbound', status: 'completed', name: TX('demo.c2.name'), to: '+493023125682',
      goal: TX('demo.c2.ziel'),
      startedAt: vor(7360), minuten: 10,
      outcome: TX('demo.c2.ergebnis'),
      summary: TX('demo.c2.bericht'),
      counterparty_commitments: [TX('demo.c2.zusage1')],
      open_points: [TX('demo.c2.offen1')],
      next_step: TX('demo.c2.schritt'),
      transcript: []
    },
    {
      id: 'c1', direction: 'inbound', status: 'completed', name: TX('demo.c1.name'), from: '+493023125999',
      goal: '', anliegen: TX('demo.c1.anliegen'),
      startedAt: vor(8815), minuten: 1,
      outcome: TX('demo.c1.ergebnis'),
      summary: TX('demo.c1.bericht'),
      counterparty_commitments: [],
      open_points: [],
      next_step: TX('demo.c1.schritt'),
      transcript: []
    }
  ];

  var ZUERST = 3;                        // so viele Anrufe stehen ohne Klick da

  var ASSISTENTEN = [
    { id: 'openai', name: 'ChatGPT', logo: 'assets/logo-openai.svg', klick: true },
    { id: 'claude', name: 'Claude', logo: 'assets/logo-claude.svg', klick: true },
    { id: 'gemini', name: 'Gemini', logo: 'assets/logo-gemini-farbe.svg', klick: false },
    { id: 'muse', name: 'Muse', logo: 'assets/logo-muse.svg', klick: false },
    { id: 'andere', name: TX('konto.andereKi'), kurz: TX('konto.andere'), logo: '', klick: false }
  ];
  var MCP = 'https://app.sundartha.com/mcp';
  var AUFTRAG = TX('vb.auftrag');   // nennt die Adresse MCP
  var PROBE = TX('konto.probe');

  /* ───────── Helfer ───────── */
  function $(id) { return document.getElementById(id); }
  function el(tag, klasse, text) {
    var e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (text != null) e.textContent = text;
    return e;
  }
  function svg(pfad, box) {
    var NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    s.setAttribute('viewBox', box || '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    p.setAttribute('d', pfad); s.appendChild(p); return s;
  }
  var KURZ = { weekday: 'short', day: 'numeric', month: 'short' }, TAG = { day: 'numeric', month: 'long' };   // Mo., 21. Dez. und 14. Januar
  var GELD = new Intl.NumberFormat(ORT, { style: 'currency', currency: 'EUR' });
  function euro(cent) { return GELD.format(cent / 100); }
  function tagesAbstand(d) {
    var a = new Date(JETZT.getFullYear(), JETZT.getMonth(), JETZT.getDate()), b = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    return Math.round((a - b) / 86400000);
  }
  function tagKurz(d) {
    var n = tagesAbstand(d);
    if (n === 0) return TX('konto.heute');
    if (n === 1) return TX('konto.gestern');
    return d.toLocaleDateString(ORT, KURZ);
  }
  function uhr(d) { return d.toLocaleTimeString(ORT, { hour: ORT === 'de-DE' ? '2-digit' : 'numeric', minute: '2-digit' }); }   // 14:32 und 2:32 PM
  function tagLang(d) {
    var n = tagesAbstand(d), vorn = n === 0 ? TX('konto.heute') + ', ' : n === 1 ? TX('konto.gestern') + ', ' : '';
    return vorn + TX('konto.wannUhr', { tag: d.toLocaleDateString(ORT, TAG), uhr: uhr(d) });
  }
  function dauer(min) { return TX(min === 0 ? 'konto.dauer0' : min === 1 ? 'konto.dauer1' : 'konto.dauerN', { n: min }); }
  /* +493023125044 → +49 30 23125 044 (nur für die Beispielnummern gedacht) */
  function schoen(nr) {
    var m = /^\+49(30)(\d{5})(\d+)$/.exec(nr);
    if (m) return '+49 ' + m[1] + ' ' + m[2] + ' ' + m[3];
    m = /^\+49(1\d{2})(\d+)$/.exec(nr);
    if (m) return '+49 ' + m[1] + ' ' + m[2];
    return nr;
  }
  function kopiere(text, danach) {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(danach, danach); else danach();
  }
  /* Rufumleitung bei Nichtmelden: der Netz-Code **61*Nummer**Sekunden# mit Hermes' Nummer fertig eingesetzt; am Handy öffnet der Knopf direkt die Telefon-App */
  document.addEventListener('DOMContentLoaded', function () {
    var c = document.getElementById('um-code'), k = document.getElementById('um-kop'), t = document.getElementById('um-tel'); if (!c) return;
    var nr = '+493023125044', code = '**61*' + nr + '**15#';
    c.textContent = code; t.href = 'tel:' + encodeURIComponent(code).replace(/\*/g, '*');
    k.addEventListener('click', function () { kopiere(code, function () { kurzZeigen(k, TX('vb.kopiert')); }); });
  });
  function kurzZeigen(knopf, text) {     // „Kopiert“ für einen Moment, dann wieder der alte Text
    var alt = knopf.dataset.alt || knopf.textContent;
    knopf.dataset.alt = alt; knopf.textContent = text; knopf.classList.add('ist-kopiert');
    clearTimeout(knopf._t);
    knopf._t = setTimeout(function () { knopf.textContent = alt; knopf.classList.remove('ist-kopiert'); }, 1800);
  }

  var PFEIL_AUS = 'M7 17 17 7M9 7h8v8', PFEIL_EIN = 'M17 7 7 17M15 17H7V9', WINKEL = 'M6 9l6 6 6-6';

  /* ───────── Kopfband: Nummer des Assistenten, Konto ───────── */
  function kopf() {
    var z = $('hermes-nummer'), k = $('hermes-nummer-k'), h = $('hermes-nummer-hinweis');
    if (!KONTO.agentNumber) { $('hermes-nummer-nr').textContent = TX('konto.nochKeine'); h.textContent = TX('konto.nummerKommt'); }
    else if (KONTO.subscription.zustand === 'zahlung_offen') h.textContent = TX('konto.niemandZahlung');
    else if (KONTO.quota.remainingMinutes <= 0) h.textContent = TX('konto.niemandZeit');
    var hAlt = h.textContent, kAlt = k.textContent;
    if (KONTO.agentNumber) $('hermes-nummer-nr').textContent = schoen(KONTO.agentNumber);
    if (KONTO.agentNumber) z.addEventListener('click', function () {
      kopiere(KONTO.agentNumber, function () {
        k.textContent = TX('vb.kopiert'); h.textContent = TX('konto.inAblage'); z.classList.add('ist-kopiert');
        clearTimeout(z._t);
        z._t = setTimeout(function () { k.textContent = kAlt; h.textContent = hAlt; z.classList.remove('ist-kopiert'); }, 1800);
      });
    });
    $('etikett-satz').textContent = TX('konto.etikett');
    [].forEach.call(document.querySelectorAll('[data-mail]'), function (e) { e.textContent = KONTO.email; });
  }

  /* ───────── Anrufe ───────── */
  var offenId = null, alleDa = false;

  function eckdaten(a) {
    var dl = el('dl', 'db-eck'), aus = a.direction === 'outbound', d = new Date(a.startedAt);
    function paar(k, v) { if (!v) return; dl.appendChild(el('dt', '', k)); dl.appendChild(el('dd', '', v)); }
    paar(TX('konto.eckNummer'), schoen(aus ? a.to : a.from));
    paar(TX('konto.eckWann'), tagLang(d));
    paar(TX('konto.eckDauer'), dauer(a.minuten));
    return dl;
  }

  function punkte(a) {
    var dl = el('dl', 'db-punkte');
    function block(titel, liste, klasse) {
      if (!liste || !liste.length) return;
      dl.appendChild(el('dt', '', titel));
      var dd = el('dd', klasse || '');
      liste.forEach(function (t) { dd.appendChild(el('span', '', t)); });
      dl.appendChild(dd);
    }
    block(TX('konto.zugesagt'), a.counterparty_commitments);
    block(TX('konto.naechster'), a.next_step ? [a.next_step] : []);
    return dl;
  }

  function wortlaut(a) {
    var h = el('div', 'db-wortlaut');
    if (!a.transcript || !a.transcript.length) return h;
    var k = el('button', 'db-text-k', TX('konto.nachlesen')), ol = el('ol', 'db-reden');
    k.type = 'button'; k.setAttribute('aria-expanded', 'false'); ol.hidden = true;
    a.transcript.forEach(function (t) {
      var li = el('li', t.role === 'agent' ? 'ist-hermes' : '');
      li.appendChild(el('b', '', t.role === 'agent' ? 'Hermes' : a.name));
      li.appendChild(el('span', '', t.text));
      ol.appendChild(li);
    });
    k.addEventListener('click', function () {
      ol.hidden = !ol.hidden;
      k.textContent = TX(ol.hidden ? 'konto.nachlesen' : 'konto.ausblenden');
      k.setAttribute('aria-expanded', String(!ol.hidden));
    });
    h.appendChild(k); h.appendChild(ol);
    return h;
  }

  function zeile(a, i) {
    var li = el('li', 'db-anruf'), aus = a.direction === 'outbound', d = new Date(a.startedAt);
    li.dataset.id = a.id;
    if (i >= ZUERST) li.classList.add('ist-spaeter');

    var k = el('button', 'db-zeile'); k.type = 'button';
    k.setAttribute('aria-expanded', 'false'); k.setAttribute('aria-controls', 'auf-' + a.id);

    var r = el('span', 'db-richtung ' + (aus ? 'ist-aus' : 'ist-ein'));
    r.appendChild(svg(aus ? PFEIL_AUS : PFEIL_EIN));
    r.title = TX(aus ? 'konto.hatAngerufen' : 'konto.hatAbgenommen');

    var wer = el('span', 'db-wer');
    wer.appendChild(el('b', '', a.name));
    wer.appendChild(el('span', '', aus ? a.goal : a.anliegen || TX('konto.fuerDich')));

    var wann = el('span', 'db-wann');
    wann.appendChild(el('b', '', tagKurz(d) + ', ' + uhr(d)));
    wann.appendChild(el('span', '', a.minuten ? TX('konto.min', { n: a.minuten }) : '–'));
    wann.dataset.kurz = tagKurz(d) + ', ' + uhr(d) + (a.minuten ? ' · ' + TX('konto.min', { n: a.minuten }) : '');   // Handy: eine Zeile

    var winkel = el('span', 'db-winkel'); winkel.appendChild(svg(WINKEL));

    k.appendChild(r); k.appendChild(wer); k.appendChild(wann); k.appendChild(winkel);

    var auf = el('div', 'db-auf'); auf.id = 'auf-' + a.id;
    var innen = el('div', 'db-auf-innen'), bericht = el('div', 'db-bericht');
    bericht.appendChild(el('p', 'db-ergebnis', a.outcome));
    bericht.appendChild(el('p', 'db-summe', a.summary));
    bericht.appendChild(punkte(a));
    bericht.appendChild(wortlaut(a));
    innen.appendChild(bericht); innen.appendChild(eckdaten(a));
    var huelle = el('div', 'db-auf-huelle'); huelle.appendChild(innen); auf.appendChild(huelle);
    auf.inert = true;

    k.addEventListener('click', function () {
      if (SCHMAL.matches) blatt(a); else oeffne(offenId === a.id ? null : a.id);
    });
    li.appendChild(k); li.appendChild(auf);
    return li;
  }

  function oeffne(id) {
    offenId = id;
    [].forEach.call($('anrufe').children, function (li) {
      var an = li.dataset.id === id;
      li.classList.toggle('ist-offen', an);
      li.querySelector('.db-zeile').setAttribute('aria-expanded', String(an));
      li.querySelector('.db-auf').inert = !an;
    });
  }

  /* ───────── Handy: Blätter von unten ─────────
     Unter 1100 px öffnet ein Anruf nicht in der Liste, sondern als Blatt (dialog#zettel); auch
     „Assistenten verbinden“ wird dort zum Blatt. Beide teilen sich Auf/Zu, Scroll-Sperre und Wegziehen. */
  var SCHMAL = matchMedia('(max-width:1099px)'), RUHIG = matchMedia('(prefers-reduced-motion:reduce)');

  function blattAuf(d) {
    d.classList.remove('geht'); d.style.transform = '';
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
    document.documentElement.classList.add('hat-blatt');
    d.scrollTop = 0;
  }
  function blattZu(d) {
    if (!d.open || d.classList.contains('geht')) return;
    if (!SCHMAL.matches || RUHIG.matches) { d.close(); return; }
    d.classList.add('geht');
    setTimeout(function () { d.classList.remove('geht'); d.style.transform = ''; if (d.open) d.close(); }, 210);
  }
  function blattEinrichten(d, griff) {
    d.addEventListener('close', function () {
      if (!document.querySelector('dialog[open]')) document.documentElement.classList.remove('hat-blatt');
    });
    d.addEventListener('click', function (e) { if (e.target === d) blattZu(d); });   // Tipp daneben
    var y0 = null, dy = 0;                                                             // am Griff nach unten wegziehen
    griff.addEventListener('touchstart', function (e) {
      if (!SCHMAL.matches || e.touches.length !== 1 || e.target.closest('button')) return;
      y0 = e.touches[0].clientY; dy = 0; d.style.transition = 'none';
    }, { passive: true });
    griff.addEventListener('touchmove', function (e) {
      if (y0 == null) return;
      dy = Math.max(0, e.touches[0].clientY - y0); d.style.transform = 'translateY(' + dy + 'px)';
    }, { passive: true });
    function los() {
      if (y0 == null) return;
      y0 = null; d.style.transition = '';
      if (dy > 90) blattZu(d); else d.style.transform = '';
    }
    griff.addEventListener('touchend', los); griff.addEventListener('touchcancel', los);
  }

  function blatt(a) {
    var d = $('zettel'), kopf = $('zettel-kopf'), rumpf = $('zettel-rumpf'), aus = a.direction === 'outbound', t = new Date(a.startedAt);
    kopf.textContent = ''; rumpf.textContent = '';

    kopf.appendChild(el('span', 'db-griff'));
    var art = el('p', 'db-zettel-art'), r = el('span', 'db-richtung ' + (aus ? 'ist-aus' : 'ist-ein'));
    r.appendChild(svg(aus ? PFEIL_AUS : PFEIL_EIN));
    art.appendChild(r); art.appendChild(el('span', '', TX(aus ? 'konto.hatAngerufen' : 'konto.hatAbgenommen')));
    var name = el('h2', '', a.name); name.id = 'zettel-t';
    var zu = el('button', 'db-zettel-zu'); zu.type = 'button'; zu.setAttribute('aria-label', TX('vb.schliessen'));
    zu.appendChild(svg('M6 6l12 12M18 6 6 18'));
    zu.addEventListener('click', function () { blattZu(d); });
    kopf.appendChild(art); kopf.appendChild(name); kopf.appendChild(zu);

    rumpf.appendChild(el('p', 'db-zettel-wann', tagLang(t) + (a.minuten ? ' · ' + dauer(a.minuten) : '')));
    rumpf.appendChild(el('p', 'db-ergebnis', a.outcome));
    rumpf.appendChild(el('p', 'db-summe', a.summary));
    rumpf.appendChild(punkte(a));
    var w = wortlaut(a), wk = w.querySelector('.db-text-k');
    if (wk) wk.addEventListener('click', function () {          // das Gespräch dorthin holen, wo der Daumen ist
      if (wk.getAttribute('aria-expanded') === 'true') wk.scrollIntoView({ block: 'start', behavior: RUHIG.matches ? 'auto' : 'smooth' });
    });
    rumpf.appendChild(w);
    var eck = eckdaten(a);                                      // Tag und Dauer stehen schon oben; unten bleibt die Nummer
    while (eck.children.length > 2) eck.removeChild(eck.lastChild);
    rumpf.appendChild(eck);

    blattAuf(d); rumpf.scrollTop = 0;
  }

  function mehr() {
    var k = $('mehr'), rest = ANRUFE.length - ZUERST;
    if (rest <= 0) { k.hidden = true; return; }
    $('anrufe').classList.toggle('zeigt-alle', alleDa);
    k.setAttribute('aria-expanded', String(alleDa));
    k.textContent = '';
    k.appendChild(el('span', '', TX(alleDa ? 'konto.weniger' : 'konto.mehr')));
    if (!alleDa) k.appendChild(el('i', '', TX('konto.aeltere', { n: rest })));
    [].forEach.call($('anrufe').children, function (li, i) {
      li.classList.toggle('ist-letzte', i === (alleDa ? ANRUFE.length : ZUERST) - 1);
    });
  }

  function anrufe() {
    var ol = $('anrufe');
    if (!ANRUFE.length) {
      ol.appendChild(el('li', 'db-leer', TX('konto.keinAnruf')));
      $('mehr').hidden = true; return;
    }
    ANRUFE.forEach(function (a, i) { ol.appendChild(zeile(a, i)); });
    $('mehr').addEventListener('click', function () {
      alleDa = !alleDa;
      if (!alleDa) {                     // beim Einklappen keinen versteckten Anruf offen lassen
        var idx = ANRUFE.findIndex(function (a) { return a.id === offenId; });
        if (idx >= ZUERST) oeffne(null);
      }
      mehr();
    });
    mehr();
  }

  /* ───────── Verbrauch und Tarif ───────── */
  function verbrauch() {
    if (!KONTO.plan) { document.querySelector('.db-seite').classList.add('ist-ohne-abo'); return; }
    /* Gezeigt wird nur der Anteil, nie eine Minutenzahl. Das Maß hat eine feste Teilung von 50 Strichen
       (einer je zwei Prozent), am Desktop wie am Handy. */
    var q = KONTO.quota, ende = new Date(KONTO.subscription.currentPeriodEnd * 1000);
    var anteil = q.includedMinutes > 0 ? Math.min(100, Math.max(0, Math.round((q.includedMinutes - q.remainingMinutes) / q.includedMinutes * 100))) : 100;
    if (q.remainingMinutes > 0 && anteil === 100) anteil = 99;      // „100 %“ erst, wenn wirklich nichts mehr da ist
    var preis = euro(KONTO.plan.amountCents);
    var tag = ende.toLocaleDateString(ORT, TAG);
    $('v-genutzt').textContent = TX('konto.prozent', { n: anteil });
    $('v-von').textContent = TX('konto.verbraucht');
    $('v-tarif').textContent = TX('konto.tarifZeile', { name: KONTO.plan.name, preis: preis });
    $('v-satz').textContent = TX(anteil < 100 ? 'konto.nochBis' : 'konto.aufgebraucht', { rest: 100 - anteil, tag: tag });
    if (KONTO.subscription.cancelAtPeriodEnd) $('v-satz').textContent = TX('konto.nochBisEnde', { rest: 100 - anteil, tag: tag });
    if (KONTO.subscription.zustand === 'zahlung_offen') $('v-satz').textContent = TX('konto.zahlungOffen');
    var mass = $('mass');
    mass.setAttribute('aria-label', TX('konto.massAria', { n: anteil }));
    function messen() {
      /* Auf Geräte-Pixel gesetzt, damit auch bei 360 px kein Strich halb gezeichnet wird. */
      var breite = mass.clientWidth, n = 50;
      var voll = anteil >= 100 ? n : anteil <= 0 ? 0 : Math.min(n - 1, Math.max(1, Math.round(anteil * n / 100)));
      var dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
      function px(v) { return Math.round(v * dpr) / dpr; }
      var dick = Math.max(1, px(breite / n * 0.56));
      function ort(i) { return px(i * (breite - dick) / (n - 1)); }
      function striche(von, bis, farbe) {
        var s = [];
        for (var i = von; i < bis; i++) s.push(px(ort(i) + dick) + 'px 0 0 ' + farbe);   // + dick: der Träger steht eine Strichbreite links vom Maß
        return s.join(',');
      }
      mass.style.setProperty('--dick', dick + 'px');
      $('mass-voll').style.boxShadow = striche(0, voll, 'var(--mass-voll)');
      $('mass-leer').style.boxShadow = striche(voll, n, 'var(--mass-leer)');
      var grenze = voll >= n ? breite : voll <= 0 ? 0 : px((ort(voll - 1) + dick + ort(voll)) / 2);
      $('mass-voll-fenster').style.width = grenze + 'px';
      $('mass-marke').style.left = grenze + 'px';
    }
    messen(); addEventListener('resize', messen);
  }

  /* ───────── Abo: Stand und Weg in die Abo-Ansicht (bezahlen.html) ─────────
     Tarif wechseln, Zahlungsmittel, Rechnungen und Kündigen stehen dort; hier steht nur, was gilt und wohin es geht. */
  function aboZiel() {
    var s = KONTO.subscription;
    return 'bezahlen.html#' + (s.zustand === 'zahlung_offen' ? 'offen' : s.cancelAtPeriodEnd ? 'gekuendigt' : KONTO.plan === TARIFE.starter ? 'abo' : 'pro');
  }
  function aboKnopf(text, klasse, ziel) {
    var k = el('a', klasse || 'db-k db-k-dunkel', text); k.href = ziel || aboZiel(); return k;
  }
  function abo() {
    var s = KONTO.subscription, h = $('abo'), text = $('abo-text'), ende = new Date(s.currentPeriodEnd * 1000);
    var tag = ende.toLocaleDateString(ORT, TAG), starter = KONTO.plan === TARIFE.starter;
    if (s.zustand === 'ohne_abo') {
      $('abo-t').textContent = TX('konto.waehlTarif');
      text.textContent = TX('konto.danachNummer');
      $('fuss-rechnungen').hidden = $('fuss-kuendigen').hidden = true;
      [TARIFE.starter, TARIFE.business].forEach(function (t) {
        var z = el('div', 'db-abo-tarif'), b = el('div'), pro = t === TARIFE.business;
        b.appendChild(el('b', '', t.name)); b.appendChild(el('span', '', TX('konto.imMonat', { preis: euro(t.amountCents) })));
        b.appendChild(el('small', '', TX(pro ? 'tarif.proMenge' : 'tarif.starterMenge')));
        z.appendChild(b); z.appendChild(aboKnopf(TX(pro ? 'tarif.proKnopf' : 'tarif.starterKnopf'), 'db-k ' + (pro ? 'db-k-dunkel' : 'db-k-linie'), 'bezahlen.html?tarif=' + (pro ? 'pro' : 'starter')));
        h.appendChild(z);
      });
      h.appendChild(el('p', 'db-eigene-notiz', TX('konto.setupHinweis')));
      return;
    }
    text.textContent = TX('konto.aboText');
    $('v-aendern').href = $('fuss-rechnungen').href = $('fuss-kuendigen').href = aboZiel();
    var wert = el('p', 'db-eigene-wert');
    wert.appendChild(el('b', '', KONTO.plan.name)); wert.appendChild(el('span', '', TX('konto.imMonat', { preis: euro(KONTO.plan.amountCents) })));
    h.appendChild(wert);
    if (s.zustand === 'zahlung_offen') $('v-aendern').textContent = TX('konto.zahlungKlaeren');
    else if (starter && KONTO.quota.remainingMinutes <= 0) $('v-aendern').textContent = TX('konto.aufPro');
    if (s.zustand === 'zahlung_offen') {
      h.appendChild(el('p', 'db-eigene-notiz ist-fehler', TX('konto.zahlungFehl')));
      h.appendChild(knoepfe([aboKnopf(TX('konto.zahlungKlaeren'))])); return;
    }
    if (s.cancelAtPeriodEnd) {
      h.appendChild(el('p', 'db-eigene-notiz', TX('konto.gekuendigtBis', { tag: tag })));
      h.appendChild(knoepfe([aboKnopf(TX('konto.aboVerwalten'))])); return;
    }
    h.appendChild(el('p', 'db-eigene-notiz', TX('konto.verlaengert', { tag: tag }) + (starter ? ' ' + TX('konto.mitPro', { preis: euro(TARIFE.business.amountCents) }) : '')));
    h.appendChild(knoepfe(starter ? [aboKnopf(TX('konto.aufPro')), aboKnopf(TX('konto.aboVerwalten'), 'db-text-k')] : [aboKnopf(TX('konto.aboVerwalten'))]));
  }
  function knoepfe(liste) { var p = el('p', 'db-abo-knoepfe'); liste.forEach(function (k) { p.appendChild(k); }); return p; }

  /* ───────── Eigene Nummer ───────── */
  function pruefe(roh) {
    var s = String(roh || '').trim();
    if (!s) return { fehler: TX('konto.nrFehlt') };
    if (/[^\d+\s()\/.\-]/.test(s)) return { fehler: TX('konto.nrZiffern') };
    var z = s.replace(/[\s()\/.\-]/g, '');
    if (z.indexOf('00') === 0) z = '+' + z.slice(2);
    else if (z.charAt(0) === '0') z = '+49' + z.slice(1);
    if (!/^\+[1-9]\d{7,14}$/.test(z)) return { fehler: TX('konto.nrKurz') };
    if (z === KONTO.agentNumber) return { fehler: TX('konto.nrAssistent') };
    return { nummer: z };
  }
  function maske(nr) {                   // wie im Produkt: die volle Nummer wird nie wieder angezeigt
    var kopf = nr.slice(0, nr.indexOf('+49') === 0 ? 6 : 4), ende = nr.slice(-3);
    return kopf.replace(/^(\+\d{2})(\d+)$/, '$1 $2') + ' ' + '•••• ' + ende;
  }

  var eigeneLage = 'leer', eigeneNotiz = '';
  function eigene() {
    var h = $('eigene'); h.textContent = ''; h.className = 'db-eigene-feld ist-' + eigeneLage;

    if (eigeneLage === 'gespeichert') {
      var z = el('p', 'db-eigene-wert');
      z.appendChild(el('b', '', maske(KONTO.privateNumber)));
      var aendern = el('button', 'db-text-k', TX('konto.aendern')), weg = el('button', 'db-text-k ist-leise', TX('konto.entfernen'));
      aendern.type = weg.type = 'button';
      aendern.addEventListener('click', function () { eigeneLage = 'bearbeiten'; eigeneNotiz = ''; eigene(); });
      weg.addEventListener('click', function () { KONTO.privateNumber = null; eigeneLage = 'leer'; eigeneNotiz = TX('konto.entfernt'); eigene(); });
      z.appendChild(aendern); z.appendChild(weg);
      h.appendChild(z);
      h.appendChild(el('p', 'db-eigene-notiz ist-gut', eigeneNotiz || TX('konto.erkennt')));
      return;
    }

    var f = el('form', 'db-form'), feld = el('input'), ok = el('button', 'db-k db-k-dunkel', TX(eigeneLage === 'bearbeiten' ? 'konto.ersetzen' : 'nummer.speichern'));
    f.noValidate = true;
    feld.type = 'tel'; feld.id = 'eigene-feld'; feld.autocomplete = 'tel'; feld.inputMode = 'tel'; feld.setAttribute('enterkeyhint', 'done');
    feld.placeholder = '+49 151 23456789'; feld.setAttribute('aria-label', TX('konto.eigeneAria'));
    feld.setAttribute('aria-describedby', 'eigene-notiz');
    ok.type = 'submit';
    f.appendChild(feld); f.appendChild(ok);
    if (eigeneLage === 'bearbeiten') {
      var ab = el('button', 'db-text-k ist-leise', TX('konto.abbrechen')); ab.type = 'button';
      ab.addEventListener('click', function () { eigeneLage = 'gespeichert'; eigeneNotiz = ''; eigene(); });
      f.appendChild(ab);
    }
    var notiz = el('p', 'db-eigene-notiz', eigeneNotiz || (eigeneLage === 'bearbeiten' ? TX('konto.bisher', { nummer: maske(KONTO.privateNumber) }) : TX('konto.mitVorwahl')));
    notiz.id = 'eigene-notiz';
    feld.addEventListener('input', function () {
      if (!f.classList.contains('hat-fehler')) return;
      f.classList.remove('hat-fehler'); feld.removeAttribute('aria-invalid'); notiz.classList.remove('ist-fehler');
      notiz.textContent = eigeneLage === 'bearbeiten' ? TX('konto.bisher', { nummer: maske(KONTO.privateNumber) }) : TX('konto.mitVorwahl');
    });
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var p = pruefe(feld.value);
      if (p.fehler) {
        f.classList.add('hat-fehler'); feld.setAttribute('aria-invalid', 'true');
        notiz.textContent = p.fehler; notiz.classList.add('ist-fehler'); notiz.setAttribute('role', 'alert');
        feld.focus(); return;
      }
      KONTO.privateNumber = p.nummer; eigeneLage = 'gespeichert';
      eigeneNotiz = TX('konto.gespeichert');
      eigene();
    });
    h.appendChild(f); h.appendChild(notiz);
    if (eigeneLage === 'bearbeiten') feld.focus();
  }

  /* ───────── Assistenten verbinden ───────── */
  var gewaehlt = 'openai';
  function logoKachel(a, gross) {
    var s = el('span', 'db-lk db-lk-' + a.id + (gross ? ' ist-gross' : ''));
    if (a.logo) { var i = el('img'); i.src = a.logo; i.alt = ''; s.appendChild(i); } else s.textContent = '+';
    return s;
  }
  function schritt(ol, titel, bauen) {
    var li = el('li'); li.appendChild(el('h3', '', titel));
    if (bauen) bauen(li);
    ol.appendChild(li);
  }
  function kopierZeile(text, knopfText, klasse) {
    var z = el('div', 'db-kopier ' + (klasse || '')), k = el('button', 'db-k db-k-dunkel ist-klein', knopfText);
    z.appendChild(el(klasse === 'ist-adresse' ? 'code' : 'blockquote', '', text));
    k.type = 'button';
    k.addEventListener('click', function () { kopiere(text, function () { kurzZeigen(k, TX('vb.kopiert')); }); });
    z.appendChild(k);
    return z;
  }
  function weg() {
    var a = ASSISTENTEN.filter(function (x) { return x.id === gewaehlt; })[0], w = $('vb-weg');
    var name = a.id === 'andere' ? TX('konto.deineKi') : a.name;
    w.textContent = '';
    var kopf = el('p', 'db-vb-kopf'); kopf.appendChild(logoKachel(a, true));
    kopf.appendChild(el('span', '', a.id === 'andere' ? TX('konto.jedeKi') : TX('konto.hermesIn', { name: a.name })));
    w.appendChild(kopf);

    var ol = el('ol', 'db-schritte');
    if (a.klick) {
      schritt(ol, TX('konto.hermesOeffnen', { name: a.name }), function (li) {
        var k = el('a', 'db-k db-k-dunkel', TX('konto.inOeffnen', { name: a.name })); k.href = '#'; k.setAttribute('role', 'button');
        k.appendChild(el('i', '', '↗'));
        k.addEventListener('click', function (e) { e.preventDefault(); });
        li.appendChild(k);
      });
      schritt(ol, TX('konto.bestaetigen'), function (li) {
        li.appendChild(el('p', '', TX('konto.fragtEinmal', { name: a.name })));
      });
    } else {
      schritt(ol, TX('konto.auftragTitel'), function (li) { li.appendChild(kopierZeile(AUFTRAG, TX('vb.kopieren'), 'ist-auftrag')); });
      schritt(ol, TX('konto.einfuegen', { name: name }), function (li) {
        li.appendChild(el('p', '', TX('konto.sagtDir', { name: a.id === 'andere' ? TX('konto.sie') : a.name })));
      });
    }
    schritt(ol, TX('konto.ausprobieren'), function (li) {
      var p = el('p', 'db-probe'); p.appendChild(el('q', '', PROBE)); li.appendChild(p);
    });
    w.appendChild(ol);

    var fuss = el('div', 'db-vb-fuss');
    fuss.appendChild(el('p', '', a.klick ? TX('konto.vonHand') : TX('konto.fragtAdresse', { name: name })));
    fuss.appendChild(kopierZeile(MCP, TX('nummer.kopieren'), 'ist-adresse'));
    w.appendChild(fuss);
  }
  function verbinden() {
    var d = $('vb'), liste = $('vb-liste');
    ASSISTENTEN.forEach(function (a) {
      var k = el('button', 'db-vb-wahlk'); k.type = 'button'; k.setAttribute('role', 'tab'); k.dataset.id = a.id;
      k.appendChild(logoKachel(a));
      var nm = el('b', '', a.kurz ? null : a.name);
      if (a.kurz) { nm.appendChild(el('span', 'nur-breit', a.name)); nm.appendChild(el('span', 'nur-schmal', a.kurz)); }   // Handy: kurzer Name
      k.appendChild(nm);
      k.appendChild(el('span', '', TX(a.klick ? 'konto.einKlick' : 'konto.einAuftrag')));
      k.addEventListener('click', function () { gewaehlt = a.id; markiere(); weg(); });
      k.id = 'vb-wahl-' + a.id;
      liste.appendChild(k);
    });
    function markiere() {
      [].forEach.call(liste.children, function (k) {
        var an = k.dataset.id === gewaehlt; k.classList.toggle('ist-an', an); k.setAttribute('aria-selected', String(an));
      });
    }
    markiere(); weg();
    blattEinrichten(d, d.querySelector('.db-griff'));
    d.querySelector('.db-vb-zu').addEventListener('click', function (e) { if (SCHMAL.matches) { e.preventDefault(); blattZu(d); } });
    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-verbinden]')) blattAuf(d);
    });
  }

  /* Wechsel zwischen Handy- und Desktop-Fassung (Fenster ziehen, Tablet drehen): nichts Halboffenes stehen lassen */
  function fassung() {
    var z = $('zettel');
    if (z.open) z.close();
    if (SCHMAL.matches) oeffne(null);
  }
  blattEinrichten($('zettel'), $('zettel-kopf'));
  if (SCHMAL.addEventListener) SCHMAL.addEventListener('change', fassung); else SCHMAL.addListener(fassung);

  kopf(); anrufe(); verbrauch(); eigene(); abo(); verbinden();
  if (location.hash === '#abrechnung') $('abrechnung').scrollIntoView();
  if (location.hash === '#verbinden') blattAuf($('vb'));   // von „Das ist die Nummer deines Assistenten“: gleich verbinden
})();
