#!/usr/bin/env python3
"""Texte der Website je Sprache: texte-de.js und texte-en.js (Format und Marken erklärt sprache.js).

Die Seiten stehen auf Deutsch im HTML; jede Textstelle trägt dort ihren Schlüssel (data-i18n, data-i18n-attr).
Texte, die erst ein Skript einsetzt, stehen nur in den beiden Wörterbüchern und werden dort gepflegt.

    python3 werkzeug/texte.py                 gleicht ab und prüft:
        - deutsche Seitentexte aus dem HTML nach texte-de.js übernehmen (das HTML ist dafür die Quelle)
        - texte-en.js in dieselbe Reihenfolge bringen
        - Fehler, wenn ein Schlüssel in einer Sprache fehlt, nirgends benutzt wird,
          oder wenn im HTML ein Text ohne Schlüssel steht
        - beide Dateien in den Ordner der Desktop-Seite kopieren
    python3 werkzeug/texte.py liste seite.html     nennt alle Textstellen einer Seite mit Nummer und Schlüssel
"""
import bisect, html as H, json, pathlib, re, shutil, sys
from html.parser import HTMLParser

ORDNER = pathlib.Path(__file__).resolve().parent.parent
DESKTOP = ORDNER.parent / 'website-entwurf-2112-f18'
SEITEN = [ORDNER / n for n in ('index.html', 'bezahlen.html', 'nummer.html', 'dashboard.html')] + [DESKTOP / 'index.html']
SKRIPTE = sorted(ORDNER.glob('*.js')) + sorted(DESKTOP.glob('*.js')) + [ORDNER / 'werkzeug' / 'unterseiten.py']
# Reihenfolge und Zwischenüberschriften der Wörterbücher: (Überschrift, Anfang der Schlüssel …)
GRUPPEN = [
    ('Titel, Kopfzeile, Sprachwahl', 'seite.', 'kopf.', 'sprache.'),
    ('Startbildschirm', 'start.'),
    ('Gespräch mit Hermes auf dem Startbildschirm', 'ruf.'),
    ('Geschichte: Ein Tag im Leben von Julius Caesar', 'tag.'),
    ('Was Hermes nicht weiß', 'schutz.'),
    ('Tarife', 'tarif.'),
    ('Ablauf und Einrichten', 'ablauf.'),
    ('Fragen', 'fragen.'),
    ('Schluss und Fußzeile', 'schluss.', 'fuss.'),
    ('Assistenten verbinden', 'vb.'),
    ('Buchen: Bezahlseite', 'buchen.'),
    ('Buchen: die Nummer', 'nummer.'),
    ('Kundenbereich', 'konto.'),
    ('Kundenbereich: Beispielanrufe des Entwurfs (im Betrieb kommen sie vom Server)', 'demo.'),
    ('Rechtliche Seiten', 'recht.'),
]
# Was in jeder Sprache gleich heißt, braucht keinen Schlüssel
GLEICH = re.compile(r'^(DE|EN|Claude|ChatGPT|Gemini|Muse|Copilot|Hermes|Starter|Pro|Hermes Pro|Hermes Starter|PayPal|Klarna|PDF|CVC|Visa\s••••\s\d+|MCP|place_call|GAIUS JULIUS CAESAR|Gaius J\. Caesar|[\d\s:.,%+×·–\-#*/]*|https?://\S+|\S+@\S+\.\w+)$')

LEER = {'br', 'img', 'input', 'meta', 'link', 'hr', 'source', 'wbr', 'col'}
EINFACH = {'em', 'b', 'strong', 'small', 'span', 'a', 'br', 'code', 'i', 'tspan', 'u'}
ATTRS = ('aria-label', 'alt', 'title', 'placeholder', 'content', 'data-satz', 'data-knopf', 'label')
ZEICHEN = re.compile(r'[A-Za-zÄÖÜäöüß0-9]')


class Text:
    def __init__(s, text, a, e): s.text, s.a, s.e = text, a, e


class Knoten:
    def __init__(s, tag, attrs, a, auf, eltern):
        s.tag, s.attrs, s.a, s.auf, s.eltern, s.kinder, s.zu_a = tag, attrs, a, auf, eltern, [], None

    def pfad(s):
        def n(k): return k.tag + ('.' + k.attrs['class'].split()[0] if k.attrs.get('class') else '') + ('#' + k.attrs['id'] if k.attrs.get('id') else '')
        return (n(s.eltern) + '/' if s.eltern and s.eltern.tag != '#' else '') + n(s)


class Baum(HTMLParser):
    """HTML lesen und zu jedem Element und Text merken, wo es in der Quelle steht."""
    def __init__(s, quelle):
        super().__init__(convert_charrefs=False)
        s.q = quelle; s.z = [0] + [m.end() for m in re.finditer('\n', quelle)]
        s.wurzel = Knoten('#', {}, 0, 0, None); s.offen = [s.wurzel]
        s.feed(quelle); s.close()

    def off(s): l, c = s.getpos(); return s.z[l - 1] + c
    def zeile(s, off): return bisect.bisect_right(s.z, off)

    def _neu(s, tag, attrs):
        a = s.off()
        k = Knoten(tag, {x: (y if y is not None else '') for x, y in attrs}, a, a + len(s.get_starttag_text()), s.offen[-1])
        s.offen[-1].kinder.append(k); return k

    def handle_starttag(s, tag, attrs):
        k = s._neu(tag, attrs)
        if tag not in LEER: s.offen.append(k)

    def handle_startendtag(s, tag, attrs): s._neu(tag, attrs)

    def handle_endtag(s, tag):
        for i in range(len(s.offen) - 1, 0, -1):
            if s.offen[i].tag == tag: s.offen[i].zu_a = s.off(); del s.offen[i:]; return

    def _text(s, text, laenge): a = s.off(); s.offen[-1].kinder.append(Text(text, a, a + laenge))
    def handle_data(s, d): s._text(d, len(d))
    def handle_entityref(s, n): roh = '&' + n + (';' if s.q[s.off() + len(n) + 1:s.off() + len(n) + 2] == ';' else ''); s._text(H.unescape(roh), len(roh))
    def handle_charref(s, n): roh = '&#' + n + (';' if s.q[s.off() + len(n) + 2:s.off() + len(n) + 3] == ';' else ''); s._text(H.unescape(roh), len(roh))


def glatt(t): return re.sub(r'[ \t\r\n]+', ' ', t)
def einfach(k): return isinstance(k, Knoten) and k.tag in EINFACH and set(k.attrs) <= {'class', 'href'} and all(isinstance(x, Text) for x in k.kinder)


def teile(kinder):
    """Der Inhalt eines Elements im Format der Wörterbücher: Zeichenkette oder Liste aus Zeichenketten und Stücken. None, wenn es dafür zu verschachtelt ist."""
    if not all(isinstance(x, Text) or einfach(x) for x in kinder): return None
    aus = []
    for x in kinder:
        if isinstance(x, Text):
            if aus and isinstance(aus[-1], str): aus[-1] += x.text
            else: aus.append(x.text)
        else:
            d = {'tag': x.tag}; t = glatt(''.join(y.text for y in x.kinder)).strip()
            if t: d['text'] = t
            if x.attrs.get('class'): d['className'] = x.attrs['class']
            if x.attrs.get('href'): d['href'] = x.attrs['href']
            aus.append(d)
    aus = [glatt(x) if isinstance(x, str) else x for x in aus]
    if aus and isinstance(aus[0], str): aus[0] = aus[0].lstrip(' ')
    if aus and isinstance(aus[-1], str): aus[-1] = aus[-1].rstrip(' ')
    aus = [x for x in aus if x != '']
    return aus[0] if len(aus) == 1 and isinstance(aus[0], str) else aus


def klartext(w): return w if isinstance(w, str) else ''.join(x if isinstance(x, str) else x.get('text', '') for x in w)


def fundstellen(b):
    """(Elemente mit eigenem Text, lose Texte neben verschachtelten Kindern, Attribute mit Text), jeweils in der Reihenfolge der Quelle"""
    el, lose, at = [], [], []

    def geh(k):
        if k.tag in ('script', 'style', 'noscript'): return
        for n in ATTRS:
            v = k.attrs.get(n)
            if v and re.search('[A-Za-zÄÖÜäöü]{2}', v) and (n != 'content' or k.attrs.get('name') == 'description'): at.append((k, n, v))
        eigen = [x for x in k.kinder if isinstance(x, Text) and ZEICHEN.search(x.text)]
        if k.tag != '#' and (eigen or 'data-i18n' in k.attrs):
            w = teile(k.kinder)
            if w is not None: el.append((k, w)); return
        lauf = None                                  # aufeinanderfolgende Textstücke (Text, Zeichenverweis, Text) sind eine Stelle
        for x in k.kinder + [None]:
            if isinstance(x, Text): lauf = Text(lauf.text + x.text, lauf.a, x.e) if lauf else Text(x.text, x.a, x.e); continue
            if lauf and ZEICHEN.search(lauf.text): lose.append((k, lauf))
            lauf = None
            if x is not None: geh(x)
    geh(b.wurzel); return el, lose, at


def attr_paare(k):
    return [tuple(t.strip() for t in p.split(':', 1)) for p in k.attrs.get('data-i18n-attr', '').split(';') if ':' in p]


def lesen(pfad):
    """Ein Wörterbuch lesen; die Reihenfolge bleibt."""
    if not pfad.exists(): return {}
    t = pfad.read_text(); t = t[t.index('{', t.index('HERMES_STRINGS.')):t.rindex('}') + 1]
    t = '\n'.join(z for z in t.split('\n') if not z.strip().startswith('//'))
    return json.loads(re.sub(r',\s*}\s*$', '}', t))


KOPF = {'de': '/* Hermes-Website: alle Texte auf Deutsch. Dieselben Schlüssel stehen in texte-en.js; sprache.js erklärt das Format.\n'
              '   Die Texte der Seiten stehen auch im HTML, dort ist ihre Quelle; werkzeug/texte.py übernimmt sie hierher und prüft beide Dateien. */',
        'en': '/* Hermes website: every text in English. The same keys are in texte-de.js; sprache.js explains the format. */'}


def schreiben(pfad, lang, woerter):
    zeilen, rest = [], dict(woerter)
    for titel, *anfaenge in GRUPPEN:
        hier = [k for k in woerter if k in rest and k.startswith(tuple(anfaenge))]
        if not hier: continue
        zeilen.append('  // ── ' + titel + ' ──')
        for k in hier: zeilen.append('  ' + json.dumps(k) + ': ' + json.dumps(rest.pop(k), ensure_ascii=False).replace('\u00a0', '\\u00a0') + ',')
    if rest: sys.exit('Schlüssel ohne Gruppe (GRUPPEN in werkzeug/texte.py): ' + ', '.join(rest))
    pfad.write_text(KOPF[lang] + '\nwindow.HERMES_STRINGS = window.HERMES_STRINGS || {};\nwindow.HERMES_STRINGS.' + lang + ' = {\n' + '\n'.join(zeilen) + '\n};\n')


def liste(pfad):
    b = Baum(pfad.read_text()); el, lose, at = fundstellen(b)
    alle = [(k.a, 'E%d' % i, k.pfad(), w, k.attrs.get('data-i18n', '')) for i, (k, w) in enumerate(el)]
    alle += [(x.a, 'L%d' % i, k.pfad(), glatt(x.text).strip(), '') for i, (k, x) in enumerate(lose)]
    alle += [(k.a, 'A%d' % i, '<%s> @%s' % (k.tag, n), v, dict((a, s) for a, s in attr_paare(k)).get(n, '')) for i, (k, n, v) in enumerate(at)]
    return b, sorted(alle, key=lambda x: x[0])


def abgleich():
    de, en = lesen(ORDNER / 'texte-de.js'), lesen(ORDNER / 'texte-en.js')
    fehler, im_html, woher = [], set(), {}
    for seite in SEITEN:
        name = seite.parent.name + '/' + seite.name
        b, stellen = liste(seite)
        for off, nr, wo, w, key in stellen:
            if not key:
                if not GLEICH.match(klartext(w).strip()): fehler.append('%s Zeile %d: Text ohne Schlüssel: %s' % (name, b.zeile(off), klartext(w)[:70]))
                continue
            if nr[0] == 'L': continue
            if key in woher and de.get(key) != w: fehler.append('%s Zeile %d: „%s“ steht in %s mit anderem Text' % (name, b.zeile(off), key, woher[key]))
            woher.setdefault(key, name); im_html.add(key); de[key] = w
    skripte = '\n'.join(p.read_text() for p in SKRIPTE if not p.name.startswith('texte-'))
    for key in de:
        if key not in im_html and not re.search(r'''['"]''' + re.escape(key) + r'''['"]''', skripte): fehler.append('„%s“ wird nirgends benutzt' % key)
        if key not in en: fehler.append('„%s“ fehlt auf Englisch' % key)
    for key in en:
        if key not in de: fehler.append('„%s“ steht nur im englischen Wörterbuch' % key)
    for m in re.finditer(r'''\b(?:TX|TH)\(\s*['"]([\w.]+)['"]''', skripte):
        if m.group(1) not in de: fehler.append('Ein Skript verlangt „%s“, der Schlüssel fehlt' % m.group(1))
    schreiben(ORDNER / 'texte-de.js', 'de', de)
    schreiben(ORDNER / 'texte-en.js', 'en', {k: en[k] for k in de if k in en} | {k: v for k, v in en.items() if k not in de})
    for n in ('texte-de.js', 'texte-en.js', 'sprache.js'): shutil.copyfile(ORDNER / n, DESKTOP / n)
    print('%d Schlüssel, davon %d aus dem HTML von %d Seiten' % (len(de), len(im_html), len(SEITEN)))
    if fehler: sys.exit('\n'.join(dict.fromkeys(fehler)) + '\n%d Fehler' % len(dict.fromkeys(fehler)))
    print('Deutsch und Englisch sind vollständig.')


if __name__ == '__main__':
    if len(sys.argv) > 2 and sys.argv[1] == 'liste':
        b, stellen = liste(pathlib.Path(sys.argv[2]).resolve())
        for off, nr, wo, w, key in stellen:
            print('%-5s %4d  %-32s %s%s' % (nr, b.zeile(off), wo[:32], json.dumps(w, ensure_ascii=False)[:200], '   ← ' + key if key else ''))
    else: abgleich()
