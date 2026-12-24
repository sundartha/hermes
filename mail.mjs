// Eine Vorlage für alle Kundenmails: aus denselben Bausteinen entstehen HTML- und Textfassung.
import fs from 'node:fs';
const esc = (s) => String(s).replace(/E-Mail/g,'E\u2011Mail').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const SERIF = "'Instrument Serif',Georgia,'Times New Roman',serif";
const SANS = "'Space Grotesk','Helvetica Neue',Helvetica,Arial,sans-serif";
const BILD = process.env.BILD ?? 'https://sundartha.com/mail/';
const FONT = process.env.FONT ?? 'https://sundartha.com/assets/fonts/';
const FUSS = {
  de: { von:'von Sundartha', firma:'Sundartha UG (haftungsbeschränkt)', ort:'Poststraße 3, 40667 Meerbusch, Deutschland', links:[['Impressum','https://sundartha.com/impressum'],['Datenschutz','https://sundartha.com/datenschutz']] },
  en: { von:'by Sundartha', firma:'Sundartha UG (haftungsbeschränkt)', ort:'Poststraße 3, 40667 Meerbusch, Germany', links:[['Legal notice','https://sundartha.com/legal/imprint'],['Privacy','https://sundartha.com/legal/privacy']] },
};
const STIL = `@font-face{font-family:'Instrument Serif';src:url(${FONT}jizBRFtNs2ka5fXjeivQ4LroWlx-6zUTjnTLgNs.woff2) format('woff2')}
@font-face{font-family:'Space Grotesk';font-weight:300 700;src:url(${FONT}V8mDoQDjQSkFtoMM3T6r8E7mPbF4C_k3HqU.woff2) format('woff2')}
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (max-width:480px){.rand{padding-left:22px!important;padding-right:22px!important}.titel{font-size:36px!important}.kopf{padding-left:22px!important}.bueste,.b-zelle{width:138px!important}.schild{font-size:12px!important}.knopf a{display:block!important;text-align:center!important}.knopf{width:100%!important}}
@media (max-width:350px){.titel{font-size:32px!important}.bueste,.b-zelle{width:112px!important}}
@media (prefers-color-scheme:dark){.wand{background:#1d1013!important}.t{color:#efe7d8!important}.l{color:#c8b9a9!important}.linie{border-color:#4d3238!important}.link{color:#e7b9a6!important}}`;

const block = {
  p: (t) => ({ html:`<p class="t" style="margin:0 0 18px;font:400 16px/1.6 ${SANS};color:#1e1b17">${esc(t)}</p>`, text:t }),
  daten: (z) => ({ html:`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 24px">${z.map(([a,b],i)=>`<tr><td class="l linie" valign="top" style="padding:11px 16px 11px 0;border-top:1px solid #cfc2ac;${i===z.length-1?'border-bottom:1px solid #cfc2ac;':''}font:400 15px/1.45 ${SANS};color:#6a5d4f">${esc(a)}</td><td class="t linie" align="right" valign="top" style="padding:11px 0;border-top:1px solid #cfc2ac;${i===z.length-1?'border-bottom:1px solid #cfc2ac;':''}font:500 15px/1.45 ${SANS};color:#1e1b17">${esc(b)}</td></tr>`).join('')}</table>`, text:z.map(([a,b])=>`${a}: ${b}`).join('\n') }),
  knopf: (t,u) => ({ html:`<table role="presentation" class="knopf" cellpadding="0" cellspacing="0" style="margin:6px 0 26px"><tr><td style="background:#55222e;border-right:4px solid #c9993f;border-bottom:4px solid #c9993f"><a href="${esc(u)}" style="display:inline-block;padding:15px 26px;font:600 16px/1.2 ${SANS};color:#efe7d8;text-decoration:none">${esc(t)}</a></td></tr></table>`, text:`${t}:\n${u}` }),
  h: (t) => ({ html:`<h2 class="t" style="margin:34px 0 12px;font:400 26px/1.2 ${SERIF};color:#1e1b17">${esc(t)}</h2>`, text:`\n${t.toUpperCase()}` }),
  klein: (h,t) => ({ html:`<h3 class="t" style="margin:20px 0 4px;font:600 14px/1.4 ${SANS};color:#1e1b17">${esc(h)}</h3><p class="t" style="margin:0;font:400 14px/1.6 ${SANS};color:#1e1b17">${esc(t)}</p>`, text:`${h}\n${t}` }),
};
export function mail({ sprache='de', betreff, vorschau, titel, bueste, schild, inhalt }) {
  const f = FUSS[sprache];
  const html = `<!DOCTYPE html>
<html lang="${sprache}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(betreff)}</title><style>${STIL}</style></head>
<body class="wand" style="margin:0;padding:0;background:#efe7d8">
<div style="display:none;max-height:0;overflow:hidden">${esc(vorschau)}</div>
<table role="presentation" class="wand" width="100%" cellpadding="0" cellspacing="0" style="background:#efe7d8"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td height="7" style="height:7px;font-size:0;line-height:0;background:#c9993f"></td></tr><tr><td height="3" style="height:3px;font-size:0;line-height:0;background:#efe7d8"></td></tr><tr><td height="7" style="height:7px;font-size:0;line-height:0;background:#8f3a2c"></td></tr><tr><td height="2" style="height:2px;font-size:0;line-height:0;background:#efe7d8"></td></tr>
<tr><td style="background:#55222e"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td class="kopf" valign="top" style="padding:26px 0 30px 40px">
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td valign="bottom" style="padding-right:8px"><img src="${BILD}fluegel.png" width="22" alt="" style="display:block;border:0"></td><td valign="bottom" style="font:400 28px/1 ${SERIF};color:#efe7d8;white-space:nowrap">Hermes</td></tr></table>
<h1 class="titel" style="margin:38px 0 0;font:400 54px/1.02 ${SERIF};letter-spacing:-.01em;color:#efe7d8">${esc(titel)}</h1>
${schild?`<table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 0"><tr><td class="schild" style="background:#efe7d8;border-right:5px solid #2c1118;border-bottom:5px solid #2c1118;padding:10px 14px 11px;font:400 13px/1.45 ${SANS};color:#4a4138"><b style="font-weight:700;letter-spacing:.06em;color:#1e1b17">${esc(schild[0])}</b><br>${esc(schild[1])}</td></tr></table>`:''}
</td>
<td class="b-zelle" valign="bottom" align="right" width="235" style="width:235px;padding-top:34px"><img class="bueste" src="${BILD}bueste-${bueste}.png" width="235" alt="" style="display:block;border:0;height:auto"></td>
</tr></table></td></tr>
<tr><td style="background:#2c1118;font-size:0;line-height:0"><img src="${BILD}fliesen.png" width="600" alt="" style="display:block;border:0;width:100%;height:auto"></td></tr>
<tr><td class="rand" style="padding:36px 40px 22px">${inhalt.map(b=>b.html).join('\n')}</td></tr>
<tr><td class="rand" style="background:#2c1118;padding:24px 40px 28px;font:400 13px/1.7 ${SANS};color:#c8b9a9">${f.firma}<br>${f.ort}<br><a href="mailto:kontakt@sundartha.com" style="color:#efe7d8">kontakt@sundartha.com</a><br>${f.links.map(([t,u])=>`<a href="${u}" style="color:#efe7d8">${t}</a>`).join(' &nbsp; ')}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [titel,'',...inhalt.flatMap(b=>[b.text,'']),'--',f.firma,f.ort,'kontakt@sundartha.com',...f.links.map(l=>l.join(': '))].join('\n');
  return { betreff, html, text };
}
const { p,daten,knopf,h,klein } = block;
const terms = (s) => JSON.parse(fs.readFileSync(`${process.env.REPO ?? '.'}/apps/web/src/data/legal/terms.${s}.json`,'utf8').replace(/ \(in Gründung\)/g,'').replace(/ \[(OFFEN|OPEN)[^\]]*\]/g,'')).sections.slice(0,-1);
const ZUST = { de:"Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle und mein Widerrufsrecht bei vollständiger Erfüllung erlischt." };
const KB='https://sundartha.com/app';
const recht = (s) => { const t=terms(s), w=t.find(x=>/Widerrufsrecht|withdraw/i.test(x.heading)); const bel=w.text, i=bel.indexOf('Folgen des Widerrufs:'), m=bel.indexOf('Muster-Widerrufsformular (');
  return { bel:[[ 'Widerrufsrecht', bel.slice(bel.indexOf('Als Verbraucher'),i).trim()],['Folgen des Widerrufs',bel.slice(i+21,m).trim()],['Muster-Widerrufsformular',bel.slice(m).replace(/^Muster-Widerrufsformular /,'').trim()]], agb:t.filter(x=>x!==w) }; };
const r=recht('de');
export const mails = {
  '1-registrierung': { betreff:'Willkommen bei Hermes', vorschau:'Dein Konto ist angelegt.', titel:'Willkommen bei Hermes.', bueste:'caesar', schild:['GAIUS JULIUS CAESAR','Geht seit 2026 nicht mehr selbst ans Telefon.'],
    inhalt:[p('Hallo,'),p('dein Konto ist angelegt. Jetzt fehlt nur noch der Tarif, dann bekommt dein Assistent seine eigene Telefonnummer.'),knopf('Tarif wählen',KB),p('Du hast dich nicht angemeldet? Dann schreib uns an kontakt@sundartha.com.')] },
  '2-vertrag': { betreff:'Dein Vertrag mit Hermes', vorschau:'Dein Abo läuft. Hier ist alles, was wir vereinbart haben.', titel:'Dein Vertrag mit Hermes.', bueste:'socrates', schild:['SOKRATES','Wusste, dass er nichts weiß. Las deshalb auch die AGB.'],
    inhalt:[p('Hallo,'),p('dein Abo läuft. Hier steht alles, was wir vereinbart haben. Heb die E-Mail gut auf.'),
      daten([['Tarif','Hermes Pro'],['Vertragsschluss','24.12.2026'],['Preis','9,99 € im Monat'],['Einrichtung, einmalig','2,00 €'],['Enthalten','1 Rufnummer, 120 Gesprächsminuten im Monat'],['Laufzeit','1 Monat, verlängert sich monatlich'],['Kündigen','jederzeit zum Ende des Zeitraums']]),
      knopf('Zum Kundenbereich',KB),
      h('Beginn vor Ende der Widerrufsfrist'),p('Beim Kauf hast du erklärt:'),p('„'+ZUST.de+'“'),
      h('Widerrufsbelehrung'),...r.bel.map(x=>klein(...x)),
      h('Allgemeine Geschäftsbedingungen'),...r.agb.map(x=>klein(x.heading,x.text))] },
  '3-tarifwechsel': { betreff:'Du hast jetzt Hermes Pro', vorschau:'Dein Tarif ist gewechselt.', titel:'Du hast jetzt\u00a0Pro.', bueste:'alexander', schild:['ALEXANDER DER GROSSE','War mit Starter auch nicht lange zufrieden.'],
    inhalt:[p('Hallo,'),p('dein Tarif ist gewechselt.'),daten([['Bisher','Hermes Starter'],['Jetzt','Hermes Pro'],['Preis','9,99 € im Monat'],['Enthalten','120 Gesprächsminuten im Monat']]),p('Alles andere in deinem Vertrag bleibt gleich. Die Rechnung kommt getrennt.'),knopf('Zum Kundenbereich',KB)] },
  '4-kuendigung': { betreff:'Bestätigung deiner Kündigung', vorschau:'Wir haben deine Kündigung erhalten.', titel:'Deine Kündigung ist\u00a0da.', bueste:'marcus',
    inhalt:[p('Hallo,'),p('hiermit bestätigen wir den Eingang deiner Kündigung.'),daten([['Eingegangen','24.12.2026, 14:05 Uhr'],['Vertrag','Hermes Pro'],['Art','ordentliche Kündigung'],['Endet am','24.01.2027']]),p('Bis dahin kannst du Hermes unverändert nutzen. Danach wird nichts mehr abgebucht.')] },
  '5-doch-geblieben': { betreff:'Deine Kündigung ist zurückgenommen', vorschau:'Dein Abo läuft weiter.', titel:'Schön, dass du bleibst.', bueste:'aphrodite', schild:['APHRODITE','Glaubt an zweite Chancen.'],
    inhalt:[p('Hallo,'),p('deine Kündigung ist zurückgenommen. Dein Abo läuft weiter wie bisher.'),daten([['Tarif','Hermes Pro'],['Preis','9,99 € im Monat'],['Nächste Abbuchung','24.01.2027']])] },
  '6-zahlung': { betreff:'Deine Zahlung hat nicht geklappt', vorschau:'Bitte prüfe dein Zahlungsmittel.', titel:'Die Zahlung hat nicht geklappt.', bueste:'marcus',
    inhalt:[p('Hallo,'),p('wir konnten den Betrag für dein Abo nicht abbuchen. Bis die Zahlung da ist, führt dein Assistent keine Anrufe.'),daten([['Tarif','Hermes Pro']]),knopf('Zahlungsmittel prüfen',KB),p('Sobald die Zahlung eingeht, geht es von selbst weiter.')] },
  '7-abo-beendet': { betreff:'Dein Abo ist beendet', vorschau:'Dein Vertrag mit Hermes ist zu Ende.', titel:'Dein Abo ist beendet.', bueste:'marcus',
    inhalt:[p('Hallo,'),p('dein Vertrag mit Hermes ist zu Ende. Dein Assistent führt keine Anrufe mehr, und es wird nichts mehr abgebucht.'),daten([['Vertrag','Hermes Pro'],['Beendet am','24.01.2027']]),p('Du kannst jederzeit wieder ein Abo abschließen.')] },
  '8-widerruf': { betreff:'Eingangsbestätigung deines Widerrufs', vorschau:'Wir haben deinen Widerruf erhalten.', titel:'Dein Widerruf ist\u00a0da.', bueste:'marcus',
    inhalt:[p('Hallo,'),p('wir haben deinen Widerruf erhalten.'),daten([['Eingegangen','24.12.2026, 14:05 Uhr (deutsche Zeit)'],['Name','Erika Beispiel'],['Vertrag','Hermes Pro'],['E-Mail-Adresse','erika@example.com']]),p('Deine Erklärung: „Hiermit widerrufe ich den folgenden Vertrag mit der Sundartha UG (haftungsbeschränkt).“'),p('Steht dir eine Rückzahlung zu, bekommst du sie spätestens 14 Tage nach diesem Eingang.'),p('Du hast das nicht abgeschickt? Dann mach den Widerruf hier rückgängig.'),knopf('Widerruf rückgängig machen','https://sundartha.com/widerruf/rueckgaengig#schluessel=beispiel')] },
};
if (process.argv[2]) { fs.mkdirSync(process.argv[2],{recursive:true}); for (const [k,m] of Object.entries(mails)) { const x=mail(m); fs.writeFileSync(`${process.argv[2]}/${k}.html`,x.html); fs.writeFileSync(`${process.argv[2]}/${k}.txt`,x.text); console.log(k,Buffer.byteLength(x.html)); } }
