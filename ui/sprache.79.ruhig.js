// GPU2Pass Open. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
// SPDX-License-Identifier: GPL-3.0-only
// Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
// GPU2Pass – Wörterbuch Deutsch=Englisch für „Ruhige Stellen schöner“ (Regeln in sprache.js). Prüfen: node tools/sprache_pruefen.mjs
window.DICTIONARY_EN += String.raw`
Ruhige Stellen schöner=Nicer calm scenes
mehr Qualität, wo man hinsieht, weniger in schneller Bewegung=more quality where you look, less in fast motion
Schwächen fallen in ruhigen Bildern auf, in schneller Bewegung kaum. Die Datei bleibt ungefähr so groß wie ohne.=Flaws show in calm pictures, hardly in fast motion. The file stays about as large as without.
Qualität VMAF #, ruhige Stellen schöner=Quality VMAF #, nicer calm scenes
Schnelle Szenen dürfen hier schwächer sein, dort fällt es kaum auf.=Fast scenes may be weaker here, you hardly notice it there.
Messung: Grafikkarte (libvmaf_cuda), jedes Bild, ruhige Stellen bevorzugt=Measurement: graphics card (libvmaf_cuda), every frame, calm scenes preferred
ruhige Stellen bevorzugt=calm scenes preferred
ruhige Stellen schöner=nicer calm scenes
Ruhige Stellen bekommen mehr Daten, schnelle weniger. Dieses Video ist eher ruhig (Ausgleich {}).=Calm scenes get more data, fast ones less. This video is rather calm (balance {}).
Ruhige Stellen bekommen mehr Daten, schnelle weniger. Dieses Video ist eher schnell (Ausgleich {}).=Calm scenes get more data, fast ones less. This video is rather fast (balance {}).
Ruhige Stellen bekommen mehr Daten, schnelle weniger. Dieses Video ist gemischt (Ausgleich {}).=Calm scenes get more data, fast ones less. This video is mixed (balance {}).
Ruhige Stellen bekommen mehr Daten, schnelle weniger. Dieses Video ist {} (Ausgleich {}).=Calm scenes get more data, fast ones less. This video is {} (balance {}).
eher ruhig=rather calm
eher schnell=rather fast
gemischt=mixed
Hinweis: Wie viel Bewegung in diesem Video steckt, ließ sich nicht feststellen ({}). Alle Stellen werden gleich behandelt.=Note: Could not find out how much motion there is in this video ({}). All scenes are treated the same.
Was macht „Ruhige Stellen schöner“?=What does “Nicer calm scenes” do?
ruhig bewegung schnell vmaf qualität verteilen spiele=calm motion fast vmaf quality distribute games
In ruhigen Bildern hat man Zeit hinzusehen, dort fallen Schwächen auf. In schneller Bewegung sieht man sie kaum. Der Schalter bei Smart 2-Pass gibt deshalb ruhigen Stellen mehr Daten und schnellen weniger, die Datei bleibt ungefähr gleich groß. Wundere dich nicht: Die schwächste Szene hat dann eine niedrigere VMAF-Zahl als ohne.=In calm pictures you have time to look, that is where flaws show. In fast motion you hardly see them. That is why this switch in Smart 2-Pass gives calm scenes more data and fast ones less, the file stays about the same size. Do not be surprised: the weakest scene then has a lower VMAF number than without.
`;
