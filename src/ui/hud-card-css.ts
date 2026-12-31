export const HUD_CARD_CSS = `
  :root {
    --color-night:#15130f; --color-card:#201d18; --color-card-2:#2a2620;
    --color-white:#f2ece3;
    --color-on-night-2:#e8e0d4; --color-on-night-3:#d6ccbd; --color-on-night-4:#b9af9f;
    --color-line-rgb:242,236,227;
    --font-serif:"Instrument Serif",Georgia,serif;
    --radius-card:22px; --radius-pill:99px;
    --font-sans:"Space Grotesk",system-ui,sans-serif;
    --ease:cubic-bezier(0.22,1,0.36,1);
    --wing-size:86px;
    --space-2:2px; --space-3:3px; --space-4:4px; --space-6:6px; --space-8:8px; --space-10:10px; --space-12:12px; --space-14:14px; --space-16:16px; --space-20:20px; --space-24:24px;
    --color-accent-light:#c8a673;
    --color-accent-light-strong:#c8a673;
    --color-accent-light-rgb:200,166,115;
    --color-accent-light-glow:rgba(var(--color-accent-light-rgb),.5);
    --wing-glow-filter:drop-shadow(0 0 16px var(--color-accent-light-glow)) drop-shadow(0 2px 8px rgba(21,19,15,.6));
  }
  body{margin:0;font-family:var(--font-sans);color:var(--color-white);background:transparent}
  .card{
    position:relative;box-sizing:border-box;width:100%;padding:22px 24px 18px;
    border-radius:var(--radius-card);overflow:hidden;
    background:
      radial-gradient(120% 90% at 50% -10%, rgba(var(--color-accent-light-rgb),.08) 0%, rgba(var(--color-accent-light-rgb),0) 55%),
      linear-gradient(165deg, var(--color-card-2) 0%, var(--color-card) 42%, var(--color-night) 100%);
    border:1px solid rgba(var(--color-accent-light-rgb),.26);
    box-shadow:0 1px 0 rgba(var(--color-line-rgb),.06) inset;
  }
  .card::after{
    /* feines Scanline-Overlay wie call.html - rein dekorativ, keine Animation
       (kein reduced-motion-Bezug noetig). */
    content:"";position:absolute;inset:0 0 auto 0;height:150px;
    background:repeating-linear-gradient(to bottom, rgba(var(--color-line-rgb),.025) 0px, rgba(var(--color-line-rgb),.025) 1px, transparent 1px, transparent 3px);
    pointer-events:none;
    mask-image:linear-gradient(to bottom, rgba(0,0,0,.8), transparent);
  }
  .eyebrow{position:relative;z-index:1;font-size:10.5px;letter-spacing:.2em;
    text-transform:uppercase;color:var(--color-on-night-4);font-weight:600}
  .hero{position:relative;z-index:1;display:flex;flex-direction:column;
    align-items:center;gap:8px;padding:14px 0 18px;text-align:center}
  /* Fester Platz fuer den Wing (86x86) - reserviert unabhaengig davon, ob die
     Canvas-Engine oder die CSS-WingMark aktiv ist (kein reportSize-Jank,
     Muster call.html .ring-wrap). */
  .wing-wrap{position:relative;width:var(--wing-size);height:var(--wing-size);
    display:grid;place-items:center;flex-shrink:0}
  .wing-canvas-mount{position:absolute;inset:0;display:flex;align-items:center;
    justify-content:center;pointer-events:none}
  .wing-canvas-mount canvas{display:block}
  .phase{font-size:10px;letter-spacing:.18em;text-transform:uppercase;color:var(--color-on-night-4)}
  .hero-title{font-family:var(--font-serif);font-size:22px;font-weight:400;color:var(--color-white)}
  /* Objekt-Listen-Wrapper (calls.html) + Basis-Regeln fuer die von
     renderRows() erzeugten Kind-Elemente (bruecke-felder.ts: ROW_CLASS=row,
     CELL_CLASS=cell, DOM ist .list > .row > .cell) - hier als EINE Quelle
     statt lokal dupliziert (G5/S2). Mit .list gescoped, damit diese
     Basis-Regeln NICHT mit dem andersartigen .row in agent-status.html
     kollidieren (dort .rows > .row-k/.row-v, kein .list-Container - s.
     Kommentar oben). Die feldspezifischen [data-field=...]-Overrides
     bleiben lokal in calls.html. */
  .list{position:relative;z-index:1;display:flex;flex-direction:column}
  .list .row{display:flex;flex-wrap:wrap;align-items:baseline;gap:10px;
    padding:11px 2px;border-top:1px solid rgba(var(--color-line-rgb),.09)}
  .list .row:first-child{border-top:1px solid rgba(var(--color-line-rgb),.16)}
  .list .cell{color:var(--color-on-night-2)}
  .foot{position:relative;z-index:1;display:flex;align-items:center;
    justify-content:space-between;margin-top:14px;padding-top:12px;
    border-top:1px solid rgba(var(--color-line-rgb),.12);font-size:11px;color:var(--color-on-night-4)}

  .w{color-scheme:var(--farbschema,light dark);--bg:light-dark(#e8e0d4,#15130f);--fg:light-dark(#1e1b17,#f2ece3);--fg2:light-dark(#4a433b,#b9af9f);--line2:light-dark(#8c8273,#746b5e);--accent:light-dark(#76592f,#c8a673);--hair:light-dark(rgba(30,27,23,.12),rgba(242,236,227,.13));--glass:light-dark(rgba(255,255,255,.44),rgba(21,19,15,.46));--glass2:light-dark(rgba(255,255,255,.5),rgba(242,236,227,.10));--rim:light-dark(rgba(255,255,255,.95),rgba(255,255,255,.26));--rim2:light-dark(rgba(255,255,255,.35),rgba(255,255,255,.07));--shade:light-dark(rgba(74,60,40,.22),rgba(0,0,0,.45));--ga:light-dark(rgba(200,166,115,.6),rgba(200,166,115,.55));--gb:light-dark(rgba(196,140,128,.4),rgba(168,96,88,.42));--gc:light-dark(rgba(255,255,255,.9),rgba(70,92,104,.40))}
  .w{position:relative;isolation:isolate;overflow:hidden;width:100%;box-sizing:border-box;padding:24px 24px 12px;border-radius:36px;display:flex;flex-direction:column;background:var(--bg);color:var(--fg);font-family:var(--font-sans)}
  .w>*{position:relative;z-index:1}
  .w h1{margin:0;font-family:var(--font-serif);font-weight:400;font-size:44px;line-height:46px;letter-spacing:-0.01em;text-wrap:balance;overflow-wrap:anywhere}
  .w h1 em{white-space:nowrap}
  .rimcard{position:absolute;inset:0;z-index:3;border-radius:inherit;pointer-events:none;box-shadow:inset 0 1px 0 var(--rim),inset 0 0 0 1px var(--rim2)}
  .szene{position:absolute;inset:0;z-index:0}
  .glow{position:absolute;border-radius:50%;filter:blur(48px);pointer-events:none;transition:opacity 1.2s ease}
  @keyframes driftA{from{transform:translate(0,0)}to{transform:translate(-26px,18px)}}
  @keyframes driftB{from{transform:translate(0,0)}to{transform:translate(22px,-16px)}}
  .ga{background:var(--ga);animation:driftA 17s ease-in-out infinite alternate}
  .gb{background:var(--gb);animation:driftB 23s ease-in-out infinite alternate}
  .gc{background:var(--gc);animation:driftA 29s ease-in-out infinite alternate-reverse}
  .sheet{margin:0 -12px;border-radius:24px;background:var(--glass);-webkit-backdrop-filter:blur(26px) saturate(1.5);backdrop-filter:blur(26px) saturate(1.5);box-shadow:inset 0 1px 0 var(--rim),inset 0 0 0 1px var(--rim2),0 18px 36px -18px var(--shade)}
  .lens{background:var(--glass2);-webkit-backdrop-filter:blur(14px) saturate(1.7);backdrop-filter:blur(14px) saturate(1.7);box-shadow:inset 0 1px 0 var(--rim),inset 0 -1px 0 var(--rim2),inset 0 0 0 1px var(--rim2)}
  .marke{display:flex;align-items:center;gap:8px}
  .marke b{font-size:13px;font-weight:600;letter-spacing:.12em;text-transform:uppercase}
  .klein .wing-wrap{--wing-size:48px;margin-left:-6px}
  .klein h1{margin-top:20px}
  @keyframes rise{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
  .rise{animation:rise .7s cubic-bezier(.22,1,.36,1) both}
  .d1{animation-delay:.09s}.d2{animation-delay:.18s}.d3{animation-delay:.27s}.d4{animation-delay:.36s}
  .zeile{display:grid;grid-template-columns:var(--spalte,112px) minmax(0,1fr);column-gap:16px;padding:12px 0}
  .zeile>:first-child{margin:0;font-size:13px;line-height:21px;color:var(--fg2)}
  .zeile>:last-child{margin:0;font-size:15px;line-height:21px;color:var(--fg);overflow-wrap:anywhere}
  .schritt{display:flex;flex-wrap:wrap;gap:2px 8px;min-width:0;padding:4px 0;font-size:14px;line-height:20px;color:var(--fg);overflow-wrap:anywhere}
  .schritt span{min-width:0}
  .schritt .was{flex:0 0 100%}
  .schritt .wer,.schritt .wann{font-size:13px;color:var(--fg2)}
  .schritt .wer+.wann::before{content:"·";margin-right:8px}
  .chat-titel{margin:12px 0 4px;font-size:13px;color:var(--fg2)}
  .feedback-tuer{height:44px;margin-left:auto;padding:0;border:0;background:none;color:var(--fg2);font:inherit;font-size:13px;white-space:nowrap;cursor:pointer}
  .feedback-tuer:hover{color:var(--fg)}
  .klein[data-feedback]{height:400px}
  .klein[data-feedback]:has(.feedback-meldung:not(:empty)){height:500px}
  .w[data-feedback]>:not(.szene,.marke,.feedback,.rimcard){visibility:hidden}
  .w>.feedback{position:absolute;inset:72px 24px 12px;display:flex;flex-direction:column}
  .klein>.feedback{inset-block-start:92px}
  .w>.feedback[hidden],.feedback .feedback-fuss[hidden]{display:none}
  .feedback-titel{margin:0;font-family:var(--font-serif);font-weight:400;font-size:40px;line-height:42px;letter-spacing:-0.01em;text-wrap:balance;overflow-wrap:anywhere}
  .w>.feedback>.feedback-bogen{flex:1 1 auto;min-height:0;margin-top:20px;padding:12px;display:flex;flex-direction:column}
  .feedback-bogen textarea{flex:1 1 auto;min-height:0;margin:0;padding:0;border:0;outline:0;resize:none;background:none;color:var(--fg);font:inherit;font-size:16px;line-height:23px;scrollbar-width:thin;scrollbar-color:var(--line2) transparent}
  .feedback-meldung,.feedback-dank{margin:0;font-size:14px;line-height:20px;color:var(--fg2)}
  .feedback-dank{padding:12px 0;border-top:1px solid var(--hair)}
  .feedback-meldung:not(:empty){padding:8px 0;color:var(--fg)}
  .feedback-meldung:empty,.feedback-dank:empty{display:none}
  .feedback-fuss{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:12px;border-top:1px solid var(--hair)}
  .feedback-wahl{display:flex;align-items:center;gap:10px;min-height:44px;font-size:13px;line-height:18px;color:var(--fg2);cursor:pointer}
  .feedback-wahl input{flex:none;width:16px;height:16px;margin:0;accent-color:var(--accent)}
  .feedback button.quiet{height:44px;flex-shrink:0;padding:0 20px;border:0;border-radius:999px;color:var(--fg);font:inherit;font-size:14px;font-weight:500;white-space:nowrap;cursor:pointer}
  .feedback button.quiet[aria-disabled="true"]{opacity:.6;cursor:default}
  :is(.feedback-tuer,.feedback button.quiet,.feedback-wahl input):focus-visible{outline:2px solid var(--color-accent-light);outline-offset:2px}
  @media (prefers-reduced-motion:reduce){.rise,.glow{animation:none !important}.glow{transition:none}}
`;
