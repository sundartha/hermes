#!/usr/bin/env python3
"""Baut die Unterseiten der Website nach fertig/: Dashboard, den Buchungsweg (Bezahlen, Nummer), AGB, Datenschutz, Impressum, Kündigen und dieselben Rechtsseiten auf Englisch.
Aufruf: python3 werkzeug/unterseiten.py
Die Unterseiten sind für Handy und Desktop dieselben. Ihre Quelle liegt nur hier; der Desktop-Ordner bekommt am Ende Kopien.
Die Rechtstexte stehen in recht/*.json (Texte von Jonas; Wortlaut dort ändern, nie hier). Die Schriften liegen als Dateien in fertig/fonts/,
keine Seite lädt etwas von fremden Servern. In jedem Fuß stehen „Verträge hier kündigen“ und „Vertrag widerrufen“ für sich."""
import base64, html, json, pathlib, re, shutil
hier = pathlib.Path(__file__).resolve().parent.parent
ziel = hier / 'fertig'; ziel.mkdir(exist_ok=True)
(ziel / 'fonts').mkdir(exist_ok=True)
SCHRIFTEN = ('instrument-serif.woff2', 'instrument-serif-italic.woff2', 'space-grotesk.woff2', 'inter.woff2')   # alle, die schriften.css nennt
for f in SCHRIFTEN: shutil.copyfile(hier / 'fonts' / f, ziel / 'fonts' / f)
SCHRIFT = (hier / 'schriften.css').read_text()
SPRACHE = (hier / 'sprache.js').read_text()   # auf den Rechtsseiten merkt es sich nur die Wahl des Umschalters (data-sprache="fest")

# ── Rechtsseiten ──
SEITEN = {('terms', 'de'): 'agb.html', ('privacy', 'de'): 'datenschutz.html', ('imprint', 'de'): 'impressum.html',
          ('terms', 'en'): 'legal-terms.html', ('privacy', 'en'): 'legal-privacy.html', ('imprint', 'en'): 'legal-imprint.html'}
FUSS = {'de': [('agb.html', 'AGB'), ('datenschutz.html', 'Datenschutz'), ('impressum.html', 'Impressum')],
        'en': [('legal-terms.html', 'Terms'), ('legal-privacy.html', 'Privacy'), ('legal-imprint.html', 'Imprint')]}
RECHT = {'de': [('kuendigen.html', 'Verträge hier kündigen'), ('/widerruf', 'Vertrag widerrufen')],
         'en': [('legal-cancel.html', 'Cancel contracts here'), ('/widerruf', 'Withdraw from contract')]}
HINWEIS_EN = 'This is an informative English translation. Only the German version is legally binding.'

def zeile(t):
    t = html.escape(t, quote=False)
    t = re.sub(r'\*\*(.+?)\*\*', r'<b>\1</b>', t)
    return re.sub(r'[\w.+-]+@[\w-]+\.[\w.-]*\w', lambda m: f'<a href="mailto:{m.group(0)}">{m.group(0)}</a>', t)

def text(t):
    aus = []
    for block in t.split('\n\n'):
        z = block.split('\n')
        if all(x.startswith('- ') for x in z): aus.append('<ul>' + ''.join(f'<li>{zeile(x[2:])}</li>' for x in z) + '</ul>')
        else: aus.append('<p>' + '<br>'.join(map(zeile, z)) + '</p>')
    return '\n'.join(aus)

def verweise(liste, datei):
    return ''.join(f'<a href="{h}"{" aria-current=page" if h == datei else ""}>{n}</a>' for h, n in liste)

def seite(datei, lang, titel, meta, beschreibung, stand, inhalt, andere):
    wechsel = f'<a class="r-sprache" href="{andere[0]}" lang="{andere[1]}" data-lang="{andere[1]}">{andere[2]}</a>' if andere else ''
    return f'''<!DOCTYPE html>
<html lang="{lang}" data-sprache="fest">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#4a1c27">
<script>
{SPRACHE}
</script>
<title>{html.escape(meta)}</title>
<meta name="description" content="{html.escape(beschreibung)}">
<style>
{SCHRIFT}{(hier / "recht.css").read_text()}</style>
</head>
<body>
<header class="r-kopf"><div class="r-innen">
<div class="r-zeile"><a class="r-marke" href="index.html">Hermes</a>{wechsel}</div>
<h1>{html.escape(titel)}</h1>
{f'<p class="r-stand">{html.escape(stand)}</p>' if stand else ''}
</div></header>
<div class="r-band"></div>
<main><div class="r-innen">
{inhalt}
</div></main>
<footer><div class="r-innen"><nav aria-label="{'Rechtliches' if lang == 'de' else 'Legal'}">{verweise(FUSS[lang], datei)}</nav>
<p class="r-recht">{verweise(RECHT[lang], datei)}</p></div></footer>
</body>
</html>
'''

fertig = {}
for (art, lang), datei in SEITEN.items():
    d = json.loads((hier / 'recht' / f'{art}.{lang}.json').read_text())
    inhalt = '\n'.join(f'<section>\n<h2>{html.escape(s["heading"], quote=False)}</h2>\n{text(s["text"])}\n</section>' for s in d['sections'])
    andere = (SEITEN[art, 'en'], 'en', 'English') if lang == 'de' else (SEITEN[art, 'de'], 'de', 'Deutsch')
    fertig[datei] = seite(datei, lang, d['title'], d['metaTitle'], d['metaDescription'], d.get('note') or (HINWEIS_EN if lang == 'en' else ''), inhalt, andere)

# Wortlaut der heutigen Seite /kuendigen in beiden Sprachen (sundartha/hermes, apps/web/src/components/site/CancelInfo.astro)
KUENDIGEN = {
    'de': ('kuendigen.html', 'Verträge kündigen', 'Verträge kündigen — Hermes von Sundartha',
           'So kündigst du deinen Hermes-Vertrag: über die Schaltfläche im Kundenbereich oder formlos per E-Mail.',
           'Du kannst deinen Hermes-Vertrag jederzeit kündigen — über deinen Kundenbereich oder formlos per E-Mail. Die Kündigung wirkt zum Ende des laufenden Abrechnungszeitraums; bis dahin bleibt dein Assistent wie gewohnt erreichbar.',
           'Im Kundenbereich', 'Der Knopf führt dich direkt zur Kündigung in deinem Kundenbereich — falls nötig, nach der Anmeldung. Nach einer kurzen Bestätigung — mit dem genauen Termin, zu dem die Kündigung wirkt — ist der Vertrag gekündigt.',
           'Verträge hier kündigen', 'Formlos per E-Mail',
           'Alternativ genügt eine E-Mail an kontakt@sundartha.com — ganz ohne Anmeldung. Wir bestätigen die Kündigung und den Termin, zu dem sie wirkt.'),
    'en': ('legal-cancel.html', 'Cancel contracts', 'Cancel contracts — Hermes by Sundartha',
           'How to cancel your Hermes contract: with the button in your customer area or informally by email.',
           'You can cancel your Hermes contract at any time — in your customer area or informally by email. The cancellation takes effect at the end of the current billing period; until then, your assistant remains available as usual.',
           'In your customer area', 'The button takes you straight to the cancellation in your customer area — after signing in, if needed. After a short confirmation — showing the exact date on which the cancellation takes effect — your contract is cancelled.',
           'Cancel contracts here', 'Informally by email',
           'Alternatively, an email to kontakt@sundartha.com is enough — no sign-in needed. We confirm the cancellation and the date on which it takes effect.'),
}
for lang, (datei, titel, meta, beschreibung, vorweg, h1, t1, knopf, h2, t2) in KUENDIGEN.items():
    andere = (KUENDIGEN['en'][0], 'en', 'English') if lang == 'de' else (KUENDIGEN['de'][0], 'de', 'Deutsch')
    fertig[datei] = seite(datei, lang, titel, meta, beschreibung, '', text(vorweg)
        + f'\n<section><h2 style="margin-top:44px">{h1}</h2>\n' + text(t1) + f'\n<a class="r-knopf" href="dashboard.html">{knopf}</a></section>\n<section><h2>{h2}</h2>\n' + text(t2) + '</section>', andere)
for datei, inhalt in fertig.items(): (ziel / datei).write_text(inhalt)

# ── Dashboard und Buchungsweg: je eine Datei, Stil, Skript und Bilder stehen darin ──
MIME = {'.svg': 'image/svg+xml', '.png': 'image/png'}
def daten(pfad):
    p = hier / pfad
    return 'data:' + MIME[p.suffix] + ';base64,' + base64.b64encode(p.read_bytes()).decode()
def eine_datei(name):
    d = (hier / name).read_text()
    d = re.sub(r'<link rel="stylesheet" href="([\w.-]+\.css)">', lambda m: '<style>\n' + (hier / m.group(1)).read_text() + '</style>', d)
    d = re.sub(r'<script src="([\w.-]+)"></script>', lambda m: '<script>\n' + (hier / m.group(1)).read_text().replace('</script', '<\\/script') + '\n</script>', d)
    d = re.sub(r'assets/[\w.-]+\.(?:svg|png)', lambda m: daten(m.group(0)), d)
    assert 'fonts.googleapis' not in d, name + ': es wird noch eine Schrift von außen geladen'
    (ziel / name).write_text(d)
    return round(len(d.encode()) / 1e6, 2)
assert 'fonts.googleapis' not in ''.join(fertig.values()), 'es wird noch eine Schrift von außen geladen'
EINZELN = ('dashboard.html', 'bezahlen.html', 'nummer.html')
print(len(fertig) + len(EINZELN), 'Seiten in', ziel, '·', ', '.join(f'{n} {eine_datei(n)} MB' for n in EINZELN))

# ── Desktop-Ordner: dieselben Unterseiten als Kopie, damit es von jeder nur eine Quelle gibt ──
DESKTOP = hier.parent / 'website-entwurf-2112-f18'
if DESKTOP.is_dir():
    for n in list(fertig) + ['bezahlen.html', 'nummer.html']: shutil.copyfile(ziel / n, DESKTOP / n)                      # gebaut, je eine Datei
    for n in ('dashboard.html', 'dashboard.css', 'dashboard.js', 'schriften.css'): shutil.copyfile(hier / n, DESKTOP / n)   # das Dashboard liegt dort als Quelle
    for f in SCHRIFTEN: shutil.copyfile(hier / 'fonts' / f, DESKTOP / 'fonts' / f)
    print(len(fertig) + 2, 'gebaute Seiten und das Dashboard nach', DESKTOP.name, 'kopiert')
