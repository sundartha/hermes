#!/usr/bin/env python3
"""Baut die Handy-Seite als eine einzige Datei, die ohne weitere Abrufe läuft.
Aufruf: python3 werkzeug/bauen.py   ->   fertig/index.html

Was dabei passiert:
- Stile und Skripte stehen danach in der Seite, die Schriften als Daten im Stil.
- Die Bilder des Startbildschirms stehen als Daten im HTML, damit das erste Bild der Seite sofort vollständig ist.
  Alle anderen Büsten legt bilder.js einmal in den Speicher (window.HERMES_BILDER).
- Büsten und Flügel werden als WebP gespeichert und auf die größte Höhe verkleinert, in der sie am Handy erscheinen.
- Das Hermes-Fenster (widgets/call-stein.html) kommt aus dem Speicher statt aus einer zweiten Datei."""
import base64, io, json, pathlib, re
from PIL import Image
hier = pathlib.Path(__file__).resolve().parent.parent
ziel = hier / 'fertig'; ziel.mkdir(exist_ok=True)
MIME = {'.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ttf': 'font/ttf'}
HOEHE = {'bueste-caesar.png': 1140, 'bueste-cleopatra.png': 700, 'bueste-alexander.png': 700, 'bueste-marcus.png': 760,
         'bueste-socrates.png': 620, 'bueste-napoleon.png': 620, 'bueste-aphrodite.png': 620, 'fluegel-gross.png': 657}   # größte Höhe in Pixeln
IM_SPEICHER = {'marcus': 'bueste-marcus.png', 'socrates': 'bueste-socrates.png', 'napoleon': 'bueste-napoleon.png',
               'aphrodite': 'bueste-aphrodite.png', 'cleopatra': 'bueste-cleopatra.png', 'alexander': 'bueste-alexander.png'}

def daten(pfad):
    p = hier / pfad
    roh, mime = p.read_bytes(), MIME[p.suffix]
    if p.name in HOEHE:
        bild = Image.open(p).convert('RGBA')
        if bild.height > HOEHE[p.name]: bild = bild.resize((round(bild.width * HOEHE[p.name] / bild.height), HOEHE[p.name]), Image.LANCZOS)
        puffer = io.BytesIO(); bild.save(puffer, 'WEBP', quality=86, method=6)
        if puffer.tell() < len(roh): roh, mime = puffer.getvalue(), 'image/webp'
    return 'data:' + mime + ';base64,' + base64.b64encode(roh).decode()

def stil(m):
    css = (hier / m.group(1)).read_text()
    css = re.sub(r'url\((fonts/[\w.-]+)\)', lambda f: 'url(%s)' % daten(f.group(1)), css)
    assert 'assets/' not in css, 'Bilder stehen nur im HTML und in bilder.js'
    return '<style>\n' + css + '</style>'

def skript(m):
    name = m.group(1); js = (hier / name).read_text()
    if name == 'buehne.js':
        alt = 'this.iframe.src = src + (src.indexOf("?") < 0 ? "?" : "&") + "r=" + Date.now();'
        assert js.count(alt) == 1
        js = js.replace(alt, 'this.iframe.src = URL.createObjectURL(new Blob([window.HERMES_WIDGETS[src]], { type: "text/html" }));')
        # Am Handy steht das Fenster in Originalgröße über dem Bild. Damit darunter Platz für das klingelnde Handy bleibt, ist es niedriger gesetzt:
        # Die Schriftgrößen der Zeilen bleiben, nur Überschrift und Abstände sind knapper.
        knapp = '<style>.w{--wingf:drop-shadow(0 1px 1.5px rgba(60,42,20,.6))!important}.w{min-height:0;padding:16px 20px 10px;border-radius:28px}.w h1{font-size:30px;line-height:32px}.kopf{min-height:64px;margin-top:12px}.verbindung{height:56px;margin-top:4px}.verbindung .wing-wrap{--wing-size:56px;margin-left:-6px}.w .sheet{margin-top:10px;padding:0 12px 6px;border-radius:20px}.zeile{--spalte:76px;column-gap:12px;padding:9px 0}.zeile>:last-child{text-wrap:balance}.fuss{margin-top:10px}</style>'
        fenster = (hier / 'widgets' / 'call-stein.html').read_text(); assert fenster.count('</head>') == 1
        js = 'window.HERMES_WIDGETS = ' + json.dumps({'widgets/call-stein.html': fenster.replace('</head>', knapp + '</head>')}) + ';\n' + js
    if name == 'bilder.js':
        js = 'window.HERMES_BILDER = ' + json.dumps({k: daten('assets/' + v) for k, v in IM_SPEICHER.items()}) + ';\n' + js
    return '<script>\n' + js.replace('</', '<\\/') + '\n</script>'

html = (hier / 'index.html').read_text()
html = re.sub(r'<link rel="stylesheet" href="([\w.-]+\.css)">', stil, html)
html = re.sub(r'<script src="([\w.-]+\.js)"></script>', skript, html)
html = re.sub(r'(?<=")assets/[\w.-]+\.(?:svg|png)(?=")', lambda m: daten(m.group(0)), html)
assert not re.search(r'(?:assets|fonts|widgets)/[\w.-]+\.\w+["\')]', html.replace('"widgets/call-stein.html"', '')), 'es zeigt noch etwas auf eine Datei'
assert '<link rel="stylesheet"' not in html and '<script src=' not in html
(ziel / 'index.html').write_text(html)
print(ziel / 'index.html', round(len(html.encode()) / 1e6, 2), 'MB')
