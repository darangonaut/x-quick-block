# X Quick Block

Chrome doplnok na rýchlejšie blokovanie účtov na X (Twitter).

## Funkcie

- **Blokovanie jedným klikom:** červené tlačidlo 🚫 pri každom tweete a na profile. Netreba prechádzať menu `⋯` ani potvrdzovací dialóg.
- **Klávesová skratka `B`:** zablokuje autora tweetu pod kurzorom.
- **Späť:** po zablokovaní sa na pár sekúnd zobrazí hláška s možnosťou odblokovať.
- **Ochrana pred omylom:** pri účte, ktorý sleduješ, si doplnok najprv vypýta potvrdenie.
- **Označenie podozrivých účtov:**
  - Oranžový odznak ⚠ znamená jeden silný alebo niekoľko slabších podozrivých znakov: chýba profilová fotka, účet je mladý, má málo followerov, extrémne veľa postov denne alebo nepomer sledovaných k followerom. Účty, ktoré sleduješ, odznak nedostanú.
  - Červený odznak ⚠ dostanú účty s handlom končiacim 6+ číslicami (`Meno12345678`), ktorý X generuje automaticky.
  - Po prejdení myšou sa ukážu dôvody. Na profile sú vypísané pod menom.

## Inštalácia

1. Stiahni repo (`git clone` alebo ZIP).
2. Otvor `chrome://extensions` a zapni **Developer mode**.
3. **Load unpacked** a vyber priečinok repa.
4. Obnov x.com.

## Ako to funguje

Doplnok nevolá žiadne API X a okrem prístupu na stránky x.com / twitter.com nepotrebuje žiadne oprávnenia. Blokovanie prejde rovnaký postup ako pri klikaní rukou (menu → Zablokovať → potvrdiť) s dočasne skrytým menu, takže platia bežné limity X. Údaje o účte (vek, followeri, počet postov) číta `page.js` z dát, s ktorými pracuje stránka X, a nikam ich neposiela.

Pred potvrdením blokovania doplnok overí, že menu aj potvrdzovací dialóg stále patria účtu, ktorý si chcel zablokovať. X totiž prvky timeline recykluje a pri nezhode doplnok akciu radšej zruší.

Keď X zmení štruktúru stránky, môže sa niečo pokaziť. Ak sa tak stane, založ issue.

## Vývoj

Čistá logika (handle z odkazov, rozpoznanie menu `⋯`, skóre podozrivých účtov) je v `lib.js` a testuje sa vstavaným test runnerom Node.js (18+, bez závislostí):

```sh
npm test
```

## Licencia

MIT
