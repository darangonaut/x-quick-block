// Čistá logika bez DOM, zdieľaná content.js a testami (node --test).
// V prehliadači beží ako content script pred content.js (rovnaký izolovaný svet) → globalThis.XQB.
(() => {
  'use strict';

  const HANDLE_RE = /^\/([A-Za-z0-9_]{1,15})$/;
  const STATUS_RE = /^\/([A-Za-z0-9_]{1,15})\/status\/\d+\/?$/;
  const MORE_RE = /^(more|víc|viac|více|další|ďalšie|mehr|más|plus|altro|więcej)$/i;
  const AT_HANDLE_RE = /@([A-Za-z0-9_]{1,15})(?![A-Za-z0-9_])/;
  const DAY = 864e5;

  // "/jack" → "jack"
  function handleFromProfileHref(href) {
    const m = (href || '').match(HANDLE_RE);
    return m ? m[1] : null;
  }

  // "/jack/status/123" → "jack"
  function handleFromStatusHref(href) {
    const m = (href || '').match(STATUS_RE);
    return m ? m[1] : null;
  }

  // Prvý @handle v texte, napr. „Zablokovať @jack“ → "jack".
  function handleInText(text) {
    const m = (text || '').match(AT_HANDLE_RE);
    return m ? m[1] : null;
  }

  function sameHandle(a, b) {
    return Boolean(a && b) && a.toLowerCase() === b.toLowerCase();
  }

  // Overenie cieľa pred blokovaním: každý zistený handle (null = nezistený) musí sedieť
  // s očakávaným a aspoň jeden musí byť zistený. Inak by sme mohli zablokovať iný účet.
  function targetMatches(expected, seen) {
    const known = seen.filter(Boolean);
    return known.length > 0 && known.every((h) => sameHandle(h, expected));
  }

  const isMoreLabel = (label) => MORE_RE.test((label || '').trim());

  // Spúšťač ⋯ menu spomedzi kandidátov (tlačidlá s aria-haspopup="menu" mimo lišty akcií).
  // 1. aria-label presne „More“ (lokalizované), 2. label to slovo obsahuje, 3. fallback: jediný
  // kandidát — keď X zmení text labelu, doplnok nesmie potichu prestať fungovať.
  // Pri viacerých nejednoznačných kandidátoch nehádame.
  function pickMoreTrigger(candidates, getLabel) {
    const exact = candidates.find((c) => isMoreLabel(getLabel(c)));
    if (exact) return exact;
    // Voľnejšia zhoda: „More options“, „Další možnosti“… — slovo „more“ kdekoľvek v labeli.
    const loose = candidates.find((c) => (getLabel(c) || '').split(/[\s,.:…-]+/).some(isMoreLabel));
    if (loose) return loose;
    return candidates.length === 1 ? candidates[0] : null;
  }

  // Body: silný signál 2, slabý 1. Odznak sa ukáže od 2 bodov. Vráti pole dôvodov alebo null.
  function assess(handle, user, avatarSrc, now = Date.now()) {
    if (user?.you_follow) return null;
    const reasons = [];
    let score = 0;
    const add = (pts, text) => { score += pts; reasons.push(text); };

    if (user ? user.default_avatar : /default_profile_images/.test(avatarSrc || '')) add(2, 'bez profilovej fotky');
    if (/\d{6,}$/.test(handle)) add(2, 'automaticky generovaný handle');
    if (user) {
      const created = Date.parse(user.created_at);
      if (!Number.isNaN(created)) {
        const days = Math.max(1, Math.round((now - created) / DAY));
        if (days < 30) add(2, `účet starý ${days} d`);
        else if (days < 90) add(1, `účet starý ${days} d`);
        const perDay = (user.statuses || 0) / days;
        if (perDay > 150) add(2, `${Math.round(perDay)} postov denne`);
      }
      if (user.followers < 10) add(1, `${user.followers} followerov`);
      if (user.following_count > 200 && user.following_count > 20 * Math.max(1, user.followers)) {
        add(1, `sleduje ${user.following_count}, jeho ${user.followers}`);
      }
    }
    if (score < 2) return null;
    // Generovaný handle je najsilnejší signál → červený odznak.
    reasons.severe = /\d{6,}$/.test(handle);
    return reasons;
  }

  const lib = {
    HANDLE_RE, STATUS_RE, MORE_RE,
    handleFromProfileHref, handleFromStatusHref, handleInText, sameHandle, targetMatches,
    isMoreLabel, pickMoreTrigger, assess,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else globalThis.XQB = lib;
})();
