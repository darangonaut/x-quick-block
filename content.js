(() => {
  'use strict';

  // X v 12/2026 prešiel na nový frontend bez data-testid → tweety a tlačidlá hľadáme podľa štruktúry
  // a aria-label. Staré data-testid selektory zostávajú ako prvá voľba pre starý frontend.
  const HANDLE_RE = /^\/([A-Za-z0-9_]{1,15})$/;
  const STATUS_RE = /^\/([A-Za-z0-9_]{1,15})\/status\/\d+\/?$/;
  const MORE_RE = /^(more|víc|viac|více|další|ďalšie|mehr|más|plus|altro|więcej)$/i;
  const PROFILE_RE = /^(profil|profile|perfil|profilo)$/i;
  const FOLLOWING_RE = /(unfollow|following|sleduji|sledujete|sleduješ|sledované|sledovaný|přestat sledovat|prestať sledovať|entfolgen|dejar de seguir)/i;
  // Fallback, keď X zmení data-testid — text položky menu v rôznych jazykoch.
  // Lookahead namiesto \b — v JS regexe je „ť“ ne-slovný znak, takže \b za ním nesedí.
  const END = '(?=\\s|$)';
  const TEXT_RE = {
    block: new RegExp(`^(block|zablokovať|zablokovat|blockieren|bloquear|bloquer|blocca|zablokuj)${END}`, 'i'),
    unblock: new RegExp(`^(unblock|odblokovať|odblokovat|blockierung aufheben|desbloquear|débloquer|sblocca|odblokuj)${END}`, 'i'),
    unfollow: new RegExp(`^(unfollow|prestať sledovať|přestat sledovat|zrušit sledování|nicht mehr folgen|entfolgen|dejar de seguir|ne plus suivre|smetti di seguire|przestań obserwować)${END}`, 'i'),
  };
  const FOLLOWING = Symbol('following');
  const DAY = 864e5;
  const ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>';

  const blocked = new Set();
  const userCache = new Map(); // handle (lowercase) → dáta z page.js
  let busy = false;
  let hoveredTweet = null;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function waitFor(find, timeout = 2500) {
    return new Promise((resolve) => {
      const hit = find();
      if (hit) return resolve(hit);
      const obs = new MutationObserver(() => {
        const el = find();
        if (el) { obs.disconnect(); clearTimeout(timer); resolve(el); }
      });
      obs.observe(document.body, { childList: true, subtree: true, attributes: true });
      const timer = setTimeout(() => { obs.disconnect(); resolve(null); }, timeout);
    });
  }

  let me = null;
  function myHandle() {
    if (me) return me;
    const links = [
      document.querySelector('[data-testid="AppTabBar_Profile_Link"]'),
      ...[...document.querySelectorAll('nav a[aria-label], header a[aria-label]')]
        .filter((a) => PROFILE_RE.test(a.getAttribute('aria-label').trim())),
    ];
    for (const a of links) {
      const m = a?.getAttribute('href')?.match(HANDLE_RE);
      if (m) return (me = m[1].toLowerCase());
    }
    return null;
  }

  // Prvky patriace priamo tomuto tweetu (nie vnoreným article, napr. odpovediam vo vlákne).
  function own(tweet, selector) {
    return [...tweet.querySelectorAll(selector)].filter((el) => el.closest('article') === tweet);
  }

  function getHandle(tweet) {
    const box = tweet.querySelector('[data-testid="User-Name"]');
    if (box) {
      for (const a of box.querySelectorAll('a[href]')) {
        const m = a.getAttribute('href').match(HANDLE_RE);
        if (m) return m[1];
      }
    }
    // Nový frontend: autor = handle z prvého permalinku (čas tweetu). Odolné voči hlavičke „X repostol“.
    for (const a of own(tweet, 'a[href*="/status/"]')) {
      const m = a.getAttribute('href').match(STATUS_RE);
      if (m) return m[1];
    }
    return null;
  }

  function findCaret(tweet) {
    const legacy = tweet.querySelector('[data-testid="caret"]');
    if (legacy) return legacy;
    const triggers = own(tweet, 'button[aria-haspopup="menu"]')
      .filter((b) => !b.closest('[role="group"]') && !b.hasAttribute('data-engagement-action'));
    return triggers.find((b) => MORE_RE.test((b.getAttribute('aria-label') || '').trim())) || null;
  }

  const isTweet = (el) => el.matches('article') && Boolean(findCaret(el) && getHandle(el));
  const allTweets = () => [...document.querySelectorAll('article')].filter(isTweet);

  function findMenuItem(action) {
    const menus = document.querySelectorAll('#layers [role="menu"], [role="menu"]');
    const menu = menus[menus.length - 1];
    if (!menu) return null;
    const byId = menu.querySelector(`[data-testid="${action}"]`);
    if (byId) return byId;
    return [...menu.querySelectorAll('[role="menuitem"]')]
      .find((el) => TEXT_RE[action].test(el.textContent.trim())) || null;
  }

  function findConfirm(action) {
    const legacy = document.querySelector('[data-testid="confirmationSheetConfirm"]');
    if (legacy) return legacy;
    for (const dlg of document.querySelectorAll('[role="alertdialog"], [role="dialog"]')) {
      const btn = [...dlg.querySelectorAll('button')].find((b) => TEXT_RE[action].test(b.textContent.trim()));
      if (btn) return btn;
    }
    return null;
  }

  function closeMenus() {
    const target = document.activeElement || document.body;
    for (const type of ['keydown', 'keyup']) {
      target.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    }
  }

  // Prejde natívny flow X: ⋯ menu → Block/Unblock → potvrdenie. Menu je počas toho skryté cez CSS.
  async function runMenuAction(caret, action, { guardFollow = false } = {}) {
    if (!caret || !caret.isConnected) throw new Error('Nenašiel som menu.');

    document.documentElement.classList.add('xqb-hide-menus');
    try {
      caret.click();
      const item = await waitFor(() => findMenuItem(action));
      if (!item) {
        closeMenus();
        throw new Error(action === 'block'
          ? 'V menu chýba „Zablokovať“ (už zablokovaný alebo vlastný tweet?).'
          : 'V menu chýba „Odblokovať“.');
      }
      if (guardFollow && findMenuItem('unfollow')) {
        closeMenus();
        throw FOLLOWING;
      }
      item.click();
      const confirm = await waitFor(() => findConfirm(action));
      if (!confirm) {
        closeMenus();
        throw new Error('Nezobrazil sa potvrdzovací dialóg.');
      }
      confirm.click();
      // Počkaj, kým dialóg zmizne, aby neprebliklo.
      await waitFor(() => !confirm.isConnected || !confirm.offsetParent, 1500);
    } finally {
      await sleep(120);
      document.documentElement.classList.remove('xqb-hide-menus');
    }
  }

  function cellsOf(handle) {
    const h = handle.toLowerCase();
    return allTweets()
      .filter((t) => getHandle(t)?.toLowerCase() === h)
      .map((t) => t.closest('[data-testid="cellInnerDiv"]') || t);
  }

  function setBlockedLook(handle, on) {
    for (const cell of cellsOf(handle)) cell.classList.toggle('xqb-blocked', on);
  }

  // findCaret() sa volá až v momente akcie — X medzitým DOM často prerenderuje.
  async function block(handle, findCaret, { force = false } = {}) {
    if (busy) return;
    if (!handle) return toast('Nepodarilo sa zistiť účet.', { kind: 'error' });

    const askFollow = () => toast(`Sleduješ @${handle}. Naozaj zablokovať?`, {
      kind: 'warn',
      timeout: 8000,
      actions: [
        { label: 'Zablokovať', fn: () => block(handle, findCaret, { force: true }) },
        { label: 'Zrušiť', fn: () => {} },
      ],
    });

    // Rýchla cesta: vieme to z dát stránky alebo z tlačidla „Sledované“ na profile, bez otvorenia menu.
    if (!force && (userCache.get(handle.toLowerCase())?.you_follow
        || (findCaret === profileCaret && profileFollowing()))) {
      return askFollow();
    }

    busy = true;
    try {
      await runMenuAction(findCaret(), 'block', { guardFollow: !force });
      blocked.add(handle.toLowerCase());
      setBlockedLook(handle, true);
      toast(`@${handle} zablokovaný`, { timeout: 6000, actions: [{ label: 'Späť', fn: () => unblock(handle, findCaret) }] });
    } catch (e) {
      if (e === FOLLOWING) askFollow();
      else toast(e.message, { kind: 'error' });
    } finally {
      busy = false;
    }
  }

  async function unblock(handle, findCaret) {
    if (busy) return;
    busy = true;
    try {
      const caret = findCaret();
      if (!caret) throw new Error(`@${handle} už nie je na stránke — odblokuj cez profil.`);
      await runMenuAction(caret, 'unblock');
      blocked.delete(handle.toLowerCase());
      setBlockedLook(handle, false);
      toast(`@${handle} odblokovaný`);
    } catch (e) {
      toast(e.message, { kind: 'error' });
    } finally {
      busy = false;
    }
  }

  // Menu tweetu; ak tweet zmizol z DOM (virtualizovaný timeline), hľadá iný tweet toho istého autora.
  function tweetCaretFinder(tweet, handle) {
    return () => {
      if (tweet.isConnected) return findCaret(tweet);
      const other = allTweets().find((t) => getHandle(t)?.toLowerCase() === handle.toLowerCase());
      return other ? findCaret(other) : null;
    };
  }

  // --- podozrivé účty ---
  // Synchrónne si vypýta dáta o účte od page.js (MAIN world). Vráti null, ak ich nenašiel.
  function inspect(el, handle) {
    el.dataset.xqbHandle = handle;
    delete el.dataset.xqbUser;
    el.dispatchEvent(new CustomEvent('xqb-inspect', { bubbles: true }));
    let user = null;
    try { user = JSON.parse(el.dataset.xqbUser || 'null'); } catch { /* ignore */ }
    if (user) userCache.set(handle.toLowerCase(), user);
    return user;
  }

  // Body: silný signál 2, slabý 1. Odznak sa ukáže od 2 bodov.
  function assess(handle, user, avatarSrc) {
    if (user?.you_follow) return null;
    const reasons = [];
    let score = 0;
    const add = (pts, text) => { score += pts; reasons.push(text); };

    if (user ? user.default_avatar : /default_profile_images/.test(avatarSrc || '')) add(2, 'bez profilovej fotky');
    if (/\d{6,}$/.test(handle)) add(2, 'automaticky generovaný handle');
    if (user) {
      const created = Date.parse(user.created_at);
      if (!Number.isNaN(created)) {
        const days = Math.max(1, Math.round((Date.now() - created) / DAY));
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

  function makeBadge(reasons, verbose) {
    const el = document.createElement('span');
    el.className = 'xqb-sus' + (reasons.severe ? ' xqb-sus-severe' : '') + (verbose ? ' xqb-sus-profile' : '');
    el.textContent = verbose ? `⚠ ${reasons.join(' · ')}` : '⚠';
    el.title = 'Podozrivý účet: ' + reasons.join(', ');
    if (!verbose) { el.setAttribute('role', 'img'); el.setAttribute('aria-label', el.title); }
    return el;
  }

  // --- profil ---
  const RESERVED = new Set(['home', 'explore', 'notifications', 'messages', 'i', 'settings',
    'search', 'compose', 'jobs', 'premium', 'communities', 'lists', 'bookmarks']);

  function profileHandle() {
    const seg = location.pathname.split('/')[1] || '';
    return /^[A-Za-z0-9_]{1,15}$/.test(seg) && !RESERVED.has(seg.toLowerCase()) ? seg : null;
  }

  const mainColumn = () => document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main') || document.body;

  // Tlačidlo Sledovať/Sledované v hlavičke profilu — v novom fronte má aria-label s @handle.
  function profileFollowButton() {
    const handle = profileHandle();
    if (!handle) return null;
    const needle = '@' + handle.toLowerCase();
    return [...mainColumn().querySelectorAll('button[aria-label]')]
      .find((b) => !b.closest('article') && !b.closest('[role="menu"]') && b.getAttribute('aria-label').toLowerCase().includes(needle)) || null;
  }

  function profileCaret() {
    const legacy = document.querySelector('[data-testid="userActions"]');
    if (legacy) return legacy;
    // ⋯ menu je v tom istom riadku ako tlačidlo Sledovať.
    let box = profileFollowButton();
    for (let i = 0; box && i < 4; i++) {
      box = box.parentElement;
      const trigger = [...(box?.querySelectorAll('button[aria-haspopup="menu"]') || [])]
        .find((b) => !b.closest('article'));
      if (trigger) return trigger;
    }
    return null;
  }

  function profileFollowing() {
    if (document.querySelector('[data-testid="primaryColumn"] [data-testid$="-unfollow"]')) return true;
    const label = profileFollowButton()?.getAttribute('aria-label') || '';
    return FOLLOWING_RE.test(label);
  }

  function decorateProfile() {
    const actions = profileCaret();
    if (!actions) return;
    const handle = profileHandle();
    let btn = actions.previousElementSibling?.classList.contains('xqb-btn') ? actions.previousElementSibling : null;

    if (!handle || handle.toLowerCase() === myHandle()) { btn?.remove(); clearProfileBadge(); return; }
    if (!btn) {
      btn = makeButton(() => block(profileHandle(), profileCaret));
      btn.classList.add('xqb-btn-profile');
      actions.insertAdjacentElement('beforebegin', btn);
    }
    // X pri SPA navigácii medzi profilmi element znovu použije — titulok treba aktualizovať.
    btn.title = `Zablokovať @${handle}`;
    btn.setAttribute('aria-label', `Zablokovať @${handle}`);

    // Hodnotenie raz na profil; ak dáta ešte nie sú, skúsi pri ďalších mutáciách (max. ~20×).
    if (profileState.handle !== handle) {
      clearProfileBadge();
      profileState = { handle, tries: 0, done: false };
    }
    if (profileState.done || profileState.tries++ > 20) return;
    const user = inspect(actions, handle);
    if (!user && profileState.tries < 20) return;
    profileState.done = true;
    const reasons = assess(handle, user, mainColumn().querySelector('a[href$="/photo"] img')?.src);
    if (reasons) {
      const badge = makeBadge(reasons, true);
      badge.id = 'xqb-profile-badge';
      const nameBox = mainColumn().querySelector('[data-testid="UserName"]');
      if (nameBox) nameBox.appendChild(badge);
      else btn.insertAdjacentElement('beforebegin', badge);
    }
  }

  let profileState = { handle: null, tries: 0, done: false };
  function clearProfileBadge() { document.getElementById('xqb-profile-badge')?.remove(); }

  // --- toast ---
  let toastWrap = null;
  function toast(text, { kind = 'info', actions = [], timeout = 3500 } = {}) {
    if (!toastWrap || !toastWrap.isConnected) {
      toastWrap = document.createElement('div');
      toastWrap.className = 'xqb-toast-wrap';
      toastWrap.setAttribute('role', 'status');
      toastWrap.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastWrap);
    }
    const el = document.createElement('div');
    el.className = `xqb-toast xqb-${kind}`;
    const span = document.createElement('span');
    span.textContent = text;
    el.appendChild(span);
    for (const { label, fn } of actions) {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.addEventListener('click', () => { el.remove(); fn(); });
      el.appendChild(btn);
    }
    toastWrap.appendChild(el);
    setTimeout(() => el.remove(), timeout);
  }

  // --- injekcia tlačidiel ---
  function makeButton(onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xqb-btn';
    btn.innerHTML = ICON;
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      btn.disabled = true;
      await onClick();
      btn.disabled = false;
    });
    return btn;
  }

  function decorate(tweet) {
    if (tweet.dataset.xqb === 'me') return;
    // X môže časť tweetu prerenderovať a naše tlačidlo zahodiť → vtedy ho pridáme znova.
    if (tweet.dataset.xqb && own(tweet, '.xqb-btn').length) {
      // Pri prvom skene ešte nemusí byť v navigácii odkaz na môj profil → vlastný tweet dostal tlačidlo.
      if (getHandle(tweet)?.toLowerCase() === myHandle()) {
        own(tweet, '.xqb-btn, .xqb-sus').forEach((el) => el.remove());
        tweet.dataset.xqb = 'me';
      }
      return;
    }
    const caret = findCaret(tweet);
    const handle = getHandle(tweet);
    if (!caret || !handle) return; // ešte sa nedorenderoval, skúsime pri ďalšej mutácii
    own(tweet, '.xqb-sus').forEach((el) => el.remove());

    if (handle.toLowerCase() === myHandle()) { tweet.dataset.xqb = 'me'; return; }
    tweet.dataset.xqb = '1';

    const btn = makeButton(() => block(handle, tweetCaretFinder(tweet, handle)));
    btn.title = `Zablokovať @${handle} (B)`;
    btn.setAttribute('aria-label', `Zablokovať @${handle}`);
    caret.insertAdjacentElement('beforebegin', btn);

    const user = userCache.get(handle.toLowerCase()) || inspect(tweet, handle);
    const avatar = tweet.querySelector('[data-testid="Tweet-User-Avatar"] img') || own(tweet, 'img[src*="profile_images"]')[0];
    const reasons = assess(handle, user, avatar?.src);
    if (reasons) btn.insertAdjacentElement('beforebegin', makeBadge(reasons, false));

    if (blocked.has(handle.toLowerCase())) {
      (tweet.closest('[data-testid="cellInnerDiv"]') || tweet).classList.add('xqb-blocked');
    }
  }

  function scan(root = document) {
    root.querySelectorAll('article').forEach(decorate);
    decorateProfile();
  }

  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; scan(); });
  }).observe(document.body, { childList: true, subtree: true });
  scan();

  // --- klávesová skratka B nad tweetom pod kurzorom ---
  document.addEventListener('mouseover', (e) => {
    hoveredTweet = e.target.closest?.('article') || hoveredTweet;
  }, { passive: true });
  document.addEventListener('mouseleave', () => { hoveredTweet = null; });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'b' && e.key !== 'B') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (!hoveredTweet || !hoveredTweet.isConnected || !hoveredTweet.matches(':hover')) return;
    const handle = getHandle(hoveredTweet);
    if (!handle || handle.toLowerCase() === myHandle()) return;
    e.preventDefault();
    e.stopPropagation();
    block(handle, tweetCaretFinder(hoveredTweet, handle));
  }, true);
})();
