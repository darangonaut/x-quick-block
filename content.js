(() => {
  'use strict';

  // X v 12/2026 prešiel na nový frontend bez data-testid → tweety a tlačidlá hľadáme podľa štruktúry
  // a aria-label. Staré data-testid selektory zostávajú ako prvá voľba pre starý frontend.
  const {
    handleFromProfileHref, handleFromStatusHref, handleInText, sameHandle, targetMatches, pickMoreTrigger, assess,
  } = globalThis.XQB;
  const PROFILE_RE = /^(profil|profile|perfil|profilo)$/i;
  const FOLLOWING_RE = /(unfollow|following|sleduji|sledujete|sleduješ|sledované|sledovaný|přestat sledovat|prestať sledovať|entfolgen|dejar de seguir)/i;
  // Fallback, keď X zmení data-testid — text položky menu v rôznych jazykoch.
  // Lookahead namiesto \b — v JS regexe je „ť“ ne-slovný znak, takže \b za ním nesedí.
  const END = '(?=\\s|$)';
  const TEXT_RE = {
    block: new RegExp(`^(block|zablokovať|zablokovat|blokovať|blokovat|blockieren|bloquear|bloquer|blocca|zablokuj|blokuj)${END}`, 'i'),
    unblock: new RegExp(`^(unblock|odblokovať|odblokovat|zrušiť blokovanie|zrušit blokování|blockierung aufheben|desbloquear|débloquer|sblocca|odblokuj)${END}`, 'i'),
    unfollow: new RegExp(`^(unfollow|prestať sledovať|přestat sledovat|zrušit sledování|nicht mehr folgen|entfolgen|dejar de seguir|ne plus suivre|smetti di seguire|przestań obserwować)${END}`, 'i'),
  };
  const FOLLOWING = Symbol('following');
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
      const h = handleFromProfileHref(a?.getAttribute('href'));
      if (h) return (me = h.toLowerCase());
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
        const h = handleFromProfileHref(a.getAttribute('href'));
        if (h) return h;
      }
    }
    // Nový frontend: autor = handle z prvého permalinku (čas tweetu). Odolné voči hlavičke „X repostol“.
    for (const a of own(tweet, 'a[href*="/status/"]')) {
      const h = handleFromStatusHref(a.getAttribute('href'));
      if (h) return h;
    }
    return null;
  }

  function findCaret(tweet) {
    const legacy = tweet.querySelector('[data-testid="caret"]');
    if (legacy) return legacy;
    const triggers = own(tweet, 'button[aria-haspopup="menu"]')
      .filter((b) => !b.closest('[role="group"]') && !b.hasAttribute('data-engagement-action'));
    return pickMoreTrigger(triggers, (b) => b.getAttribute('aria-label'));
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

  // Kde môže byť potvrdzovacie okno. Nový frontend X nemusí dávať role=dialog, preto aj aria-modal a #layers.
  const DIALOG_SEL = '[role="alertdialog"], [role="dialog"], [aria-modal="true"]';

  function findConfirm(action) {
    const legacy = document.querySelector('[data-testid="confirmationSheetConfirm"]');
    if (legacy) return legacy;
    const matches = (b) => TEXT_RE[action].test(b.textContent.trim())
      || TEXT_RE[action].test((b.getAttribute('aria-label') || '').trim());
    for (const scope of document.querySelectorAll(`${DIALOG_SEL}, #layers`)) {
      const btn = [...scope.querySelectorAll('button, [role="button"]')]
        // Nie položka menu, z ktorej sme prišli, a nie naše vlastné 🚫 tlačidlá (napr. v okne s fotkou).
        .filter((b) => !b.closest('[role="menu"]') && !b.closest('.xqb-btn, .xqb-toast-wrap'))
        .find(matches);
      if (btn) return btn;
    }
    return null;
  }

  // Čo je práve otvorené ako okno, keď sa potvrdenie nenašlo. Len štruktúra a popisy tlačidiel,
  // aby sa podľa toho dal opraviť findConfirm. Používateľ si to skopíruje tlačidlom v hlásení.
  function dialogSnapshot(action) {
    const short = (t, n = 80) => (t || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const describe = (el) => ({
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role'),
      modal: el.getAttribute('aria-modal'),
      testid: el.getAttribute('data-testid'),
      text: short(el.textContent, 160),
      buttons: [...el.querySelectorAll('button, [role="button"], [role="menuitem"]')].slice(0, 12).map((b) => ({
        tag: b.tagName.toLowerCase(), role: b.getAttribute('role'), label: short(b.getAttribute('aria-label')), text: short(b.textContent),
      })),
    });
    const layers = document.querySelector('#layers');
    return JSON.stringify({
      ext: typeof chrome !== 'undefined' ? chrome.runtime?.getManifest?.().version : null,
      action,
      url: location.pathname.split('/').slice(0, 2).join('/'),
      dialogs: [...document.querySelectorAll(DIALOG_SEL)].slice(0, 4).map(describe),
      layers: layers ? [...layers.children].slice(0, 4).map(describe) : null,
    });
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = Object.assign(document.createElement('textarea'), { value: text });
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    toast('Diagnostika je v schránke.');
  }

  class NoConfirm extends Error {
    constructor(action, snapshot) {
      super(action === 'block'
        ? 'X neukázal potvrdenie a účet zostal nezablokovaný.'
        : 'X neukázal potvrdenie a účet zostal zablokovaný.');
      this.snapshot = snapshot;
    }
  }

  // Po akcii bez potvrdenia: otvorí menu znova a pozrie, či už ponúka opačnú položku.
  // Menu aj opačnú položku overuje voči handle — recyklovaný DOM by inak mohol ukázať menu
  // iného (už zablokovaného) účtu a falošne nahlásiť úspech. Vráti 'yes' | 'no' | 'unknown'.
  async function actionTookEffect(caret, action, handle) {
    if (!caret?.isConnected) return 'unknown';
    await sleep(300);
    if (!verifyTarget(handle, caret)) return 'unknown';
    caret.click();
    const opposite = await waitFor(() => findMenuItem(action === 'block' ? 'unblock' : 'block'), 1500);
    const owned = opposite && verifyTarget(handle, caret, opposite.textContent);
    closeMenus();
    await sleep(100);
    if (!opposite) return 'no';
    return owned ? 'yes' : 'unknown';
  }

  function closeMenus() {
    const target = document.activeElement || document.body;
    for (const type of ['keydown', 'keyup']) {
      target.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    }
  }

  // Komu patrí ⋯ menu: autor tweetu, v ktorom je, alebo profil, na ktorom sme.
  function caretOwner(caret) {
    if (!caret?.isConnected) return null;
    const tweet = caret.closest('article');
    return tweet ? getHandle(tweet) : profileHandle();
  }

  // Ochrana pred recyklovaným DOM: X virtualizuje timeline a ten istý uzol môže medzitým
  // zobrazovať iný tweet. Pred akciou overíme, že menu aj dialóg patria očakávanému účtu.
  // Vráti false pri nezhode alebo keď sa účet nedá overiť vôbec.
  function verifyTarget(handle, caret, ...texts) {
    return targetMatches(handle, [caretOwner(caret), ...texts.map(handleInText)]);
  }

  const mismatch = (handle) => new Error(`Menu nepatrí @${handle} (stránka sa medzitým zmenila) — nič som neurobil.`);

  // Prejde natívny flow X: ⋯ menu → Block/Unblock → potvrdenie. Menu je počas toho skryté cez CSS.
  async function runMenuAction(caret, action, { handle, guardFollow = false } = {}) {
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
      if (!verifyTarget(handle, caret, item.textContent)) {
        closeMenus();
        throw mismatch(handle);
      }
      if (guardFollow && findMenuItem('unfollow')) {
        closeMenus();
        throw FOLLOWING;
      }
      item.click();
      // Plných 2,5 s: Escape v closeMenus() by inak mohol zrušiť pomaly sa otvárajúci dialóg.
      const confirm = await waitFor(() => findConfirm(action));
      if (!confirm) {
        // Nový frontend X môže blokovať hneď, bez potvrdenia. Overíme to v menu.
        const snapshot = dialogSnapshot(action);
        closeMenus();
        const effect = await actionTookEffect(caret, action, handle);
        if (effect === 'yes') return;
        if (effect === 'unknown') throw new Error(`Neviem overiť, či sa akcia na @${handle} prejavila (stránka sa medzitým zmenila).`);
        throw new NoConfirm(action, snapshot);
      }
      // Overenie tesne pred potvrdením — handle čítame znova z menu tweetu aj z textu dialógu.
      // Tlačidlo nájdené len v #layers nemá dialógového predka — vtedy berieme jeho vrstvu
      // a k tomu text aj aria-label samotného tlačidla.
      const dialog = confirm.closest(DIALOG_SEL) || confirm.closest('#layers > *');
      if (!verifyTarget(handle, caret, item.isConnected ? item.textContent : '', dialog?.textContent,
        confirm.textContent, confirm.getAttribute('aria-label'))) {
        closeMenus();
        throw mismatch(handle);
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
      await runMenuAction(findCaret(), 'block', { handle, guardFollow: !force });
      blocked.add(handle.toLowerCase());
      setBlockedLook(handle, true);
      toast(`@${handle} zablokovaný`, { timeout: 6000, actions: [{ label: 'Späť', fn: () => unblock(handle, findCaret) }] });
    } catch (e) {
      if (e === FOLLOWING) askFollow();
      else if (e instanceof NoConfirm) {
        toast(e.message, { kind: 'error', timeout: 15000, actions: [{ label: 'Kopírovať diagnostiku', fn: () => copyText(e.snapshot) }] });
      } else toast(e.message, { kind: 'error' });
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
      await runMenuAction(caret, 'unblock', { handle });
      blocked.delete(handle.toLowerCase());
      setBlockedLook(handle, false);
      toast(`@${handle} odblokovaný`);
    } catch (e) {
      const actions = e instanceof NoConfirm ? [{ label: 'Kopírovať diagnostiku', fn: () => copyText(e.snapshot) }] : [];
      toast(e.message, { kind: 'error', timeout: actions.length ? 15000 : 3500, actions });
    } finally {
      busy = false;
    }
  }

  // Menu tweetu; ak tweet zmizol z DOM (virtualizovaný timeline), hľadá iný tweet toho istého autora.
  function tweetCaretFinder(tweet, handle) {
    return () => {
      // Uzol mohol byť recyklovaný pre iný tweet → použiť ho len ak stále patrí tomu istému autorovi.
      if (tweet.isConnected && sameHandle(getHandle(tweet), handle)) return findCaret(tweet);
      const other = allTweets().find((t) => sameHandle(getHandle(t), handle));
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
    // X recykluje uzly timeline: ten istý article môže ukazovať tweet iného autora. Staré tlačidlo
    // by blokovalo pôvodného autora (cez jeho iný tweet na stránke) a odznak by patril jemu.
    const current = getHandle(tweet);
    if (tweet.dataset.xqb && current && !sameHandle(current, tweet.dataset.xqbFor)) {
      own(tweet, '.xqb-btn, .xqb-sus').forEach((el) => el.remove());
      delete tweet.dataset.xqb;
    }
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
    const handle = current;
    if (!caret || !handle) return; // ešte sa nedorenderoval, skúsime pri ďalšej mutácii
    own(tweet, '.xqb-sus').forEach((el) => el.remove());

    tweet.dataset.xqbFor = handle;
    // Recyklovaný uzol si nesie stmavenie predchádzajúceho (zablokovaného) autora.
    (tweet.closest('[data-testid="cellInnerDiv"]') || tweet).classList.toggle('xqb-blocked', blocked.has(handle.toLowerCase()));
    if (handle.toLowerCase() === myHandle()) { tweet.dataset.xqb = 'me'; return; }
    tweet.dataset.xqb = '1';

    // Autora čítame až pri kliknutí: recyklácia mohla prísť po poslednom skene.
    const btn = makeButton(() => {
      const h = getHandle(tweet);
      if (!sameHandle(h, handle)) return toast(`Tweet sa medzitým zmenil (@${handle} → @${h || '?'}), nič som neurobil.`, { kind: 'error' });
      return block(h, tweetCaretFinder(tweet, h));
    });
    btn.title = `Zablokovať @${handle} (B)`;
    btn.setAttribute('aria-label', `Zablokovať @${handle}`);
    caret.insertAdjacentElement('beforebegin', btn);

    const user = userCache.get(handle.toLowerCase()) || inspect(tweet, handle);
    const avatar = tweet.querySelector('[data-testid="Tweet-User-Avatar"] img') || own(tweet, 'img[src*="profile_images"]')[0];
    const reasons = assess(handle, user, avatar?.src);
    if (reasons) btn.insertAdjacentElement('beforebegin', makeBadge(reasons, false));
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
