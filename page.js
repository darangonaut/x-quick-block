// Beží v MAIN world stránky X (nie v izolovanom svete content scriptu), aby videl React props.
// Content script si vypýta dáta o účte synchrónne cez DOM event 'xqb-inspect':
//   el.dataset.xqbHandle = 'handle' → dispatch → prečíta el.dataset.xqbUser (JSON alebo "null").
(() => {
  'use strict';

  const SKIP_KEYS = new Set(['_owner', '_store', 'return', 'alternate', 'stateNode', 'child', 'sibling', 'ref']);

  function fiberOf(el) {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    return key ? el[key] : null;
  }

  // Normalizuje oba tvary, v ktorých X drží používateľa (GraphQL result aj plochú entitu).
  function asUser(o) {
    const L = o.legacy;
    if (L && typeof L === 'object' && typeof L.followers_count === 'number') {
      const avatar = o.avatar?.image_url || L.profile_image_url_https || '';
      return {
        screen_name: o.core?.screen_name ?? L.screen_name,
        created_at: o.core?.created_at ?? L.created_at,
        followers: L.followers_count,
        following_count: L.friends_count,
        statuses: L.statuses_count,
        default_avatar: Boolean(L.default_profile_image) || avatar.includes('default_profile_images'),
        you_follow: Boolean(o.relationship_perspectives?.following ?? L.following),
      };
    }
    if (typeof o.screen_name === 'string' && typeof o.followers_count === 'number') {
      return {
        screen_name: o.screen_name,
        created_at: o.created_at,
        followers: o.followers_count,
        following_count: o.friends_count,
        statuses: o.statuses_count,
        default_avatar: Boolean(o.default_profile_image) || String(o.profile_image_url_https || '').includes('default_profile_images'),
        you_follow: Boolean(o.following),
      };
    }
    return null;
  }

  function search(root, handle, budget, maxDepth = 5) {
    const seen = new Set();
    const stack = [[root, 0]];
    while (stack.length && budget.left-- > 0) {
      const [o, depth] = stack.pop();
      if (!o || typeof o !== 'object' || seen.has(o) || o instanceof Node || o === window) continue;
      seen.add(o);
      const u = asUser(o);
      if (u && String(u.screen_name).toLowerCase() === handle) return u;
      if (depth >= maxDepth) continue;
      for (const k of Object.keys(o)) {
        if (SKIP_KEYS.has(k)) continue;
        let v;
        try { v = o[k]; } catch { continue; }
        if (v && typeof v === 'object') stack.push([v, depth + 1]);
      }
    }
    return null;
  }

  document.addEventListener('xqb-inspect', (e) => {
    const el = e.target;
    const handle = el.dataset?.xqbHandle?.toLowerCase();
    if (!handle) return;
    let user = null;
    try {
      const budget = { left: 5000 };
      let f = fiberOf(el);
      for (let i = 0; f && i < 40 && !user && budget.left > 0; i++, f = f.return) {
        user = search(f.memoizedProps, handle, budget);
      }
    } catch { /* React internals sa zmenili — content script ide na DOM fallback */ }
    el.dataset.xqbUser = JSON.stringify(user);
  });
})();
