// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Wörterbuch Deutsch=Englisch für CVVDP als Messverfahren (Regeln in sprache.js). Prüfen: node tools/sprache_pruefen.mjs
window.DICTIONARY_EN += String.raw`
CVVDP
CVVDP #
CVVDP #–#
Qualität CVVDP #=Quality CVVDP #
CVVDP im Schnitt=average CVVDP
cvvdp colorvideovdp jod messen qualität verfahren metrik hdr flackern farbe=cvvdp colorvideovdp jod measure quality method metric hdr flicker colour color
Stück #: CVVDP #, schwächste Sekunde # – {}=Piece #: CVVDP #, weakest second # – {}
Szene #/# · CQ # · CVVDP #=Scene #/# · CQ # · CVVDP #
Fertig: Video # MB → # MB | CVVDP # im Schnitt, schwächste Szene # | CQ #–# | # s (# Bilder/s)=Done: video # MB → # MB | average CVVDP #, weakest scene # | CQ #–# | # s (# fps)
Hinweis: CVVDP geht hier nur bis 240 Bilder je Sekunde. Dieses Video wird mit VMAF gemessen, Ziel #.=Note: CVVDP only works up to 240 frames per second here. This video is measured with VMAF, target #.
HDR ({}): CVVDP rechnet hier mit einem HDR-Bildschirm mit 1500 cd/m² in einem dunklen Raum.=HDR ({}): CVVDP assumes an HDR screen with 1500 cd/m² in a dark room here.
CVVDP der Szene=CVVDP of the scene
CVVDP der schwächsten Sekunde=CVVDP of the weakest second
Linie oben: CVVDP je Szene, {} bis 10=Line at the top: CVVDP per scene, {} to 10
CVVDP achtet auch auf Farbe und Flackern, SSIMULACRA 2 macht schnelle Spiele viel größer=CVVDP also looks at colour and flicker, SSIMULACRA 2 makes fast games much larger
Achtet auch auf Farbe und Flackern und ist auch für HDR gemacht. Mit 9,55 werden die Dateien ungefähr so groß wie mit VMAF 93.=Also looks at colour and flicker and is made for HDR, too. At 9.55, files are about as large as with VMAF 93.
Original behalten – gemessen wurde mit {}. Ob die Datei VMAF {} erreicht, ist deshalb nicht bekannt.=Original kept – measured with {}, so it is not known whether the file reaches VMAF {}.
CVVDP gibt es nur mit Turbo. Bitte Turbo einschalten oder mit VMAF messen.=CVVDP is only available with Turbo. Please turn on Turbo or measure with VMAF.
Messung: Grafikkarte (CVVDP), jedes 3. Bild=Measurement: graphics card (CVVDP), every 3rd frame
Messung: Grafikkarte (CVVDP), jedes 5. Bild=Measurement: graphics card (CVVDP), every 5th frame
Messung: Grafikkarte (CVVDP), jedes 7. Bild=Measurement: graphics card (CVVDP), every 7th frame
Messung: Grafikkarte (SSIMULACRA 2), jedes 3. Bild=Measurement: graphics card (SSIMULACRA 2), every 3rd frame
Grafikkarte (CVVDP), jedes 3. Bild=Graphics card (CVVDP), every 3rd frame
Grafikkarte (CVVDP), jedes {}. Bild=Graphics card (CVVDP), every {}th frame
Was ist CVVDP?=What is CVVDP?
Ein Messverfahren der Universität Cambridge mit Noten bis 10. Es achtet auch auf Farbe und Flackern und ist auch für HDR gemacht. Unterschiede sieht man erst in den Nachkommastellen: 9,55 ergibt ungefähr so große Dateien wie VMAF 93, ab 9,80 ist die Qualität sehr hoch. Du findest es bei Smart 2-Pass unter „Qualität messen mit“, wenn Turbo an ist.=A way to measure quality from the University of Cambridge with scores up to 10. It also looks at colour and flicker and is made for HDR, too. Differences only show in the decimals: 9.55 gives files about as large as VMAF 93, from 9.80 the quality is very high. You find it in Smart 2-Pass at “Measure quality with” when Turbo is on.
`;
