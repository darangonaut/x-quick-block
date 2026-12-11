const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib.js');

test('handle z odkazu na profil', () => {
  assert.equal(lib.handleFromProfileHref('/jack'), 'jack');
  assert.equal(lib.handleFromProfileHref('/Some_User99'), 'Some_User99');
  assert.equal(lib.handleFromProfileHref('/jack/status/1'), null);
  assert.equal(lib.handleFromProfileHref('/this_handle_is_too_long'), null);
  assert.equal(lib.handleFromProfileHref('https://x.com/jack'), null);
  assert.equal(lib.handleFromProfileHref(null), null);
});

test('handle z permalinku tweetu', () => {
  assert.equal(lib.handleFromStatusHref('/jack/status/20'), 'jack');
  assert.equal(lib.handleFromStatusHref('/jack/status/20/'), 'jack');
  assert.equal(lib.handleFromStatusHref('/jack/status/20/photo/1'), null);
  assert.equal(lib.handleFromStatusHref('/jack'), null);
  assert.equal(lib.handleFromStatusHref(undefined), null);
});

test('handle z textu menu a dialógu', () => {
  assert.equal(lib.handleInText('Block @jack'), 'jack');
  assert.equal(lib.handleInText('Zablokovať @Some_User99?'), 'Some_User99');
  assert.equal(lib.handleInText('Block'), null);
  assert.equal(lib.handleInText('mail a@b'), 'b');
  assert.equal(lib.handleInText(''), null);
});

test('overenie cieľa pred blokovaním', () => {
  assert.equal(lib.targetMatches('jack', ['jack']), true);
  assert.equal(lib.targetMatches('Jack', ['jack', null, 'JACK']), true);
  // Recyklovaný uzol: tweet už patrí inému účtu.
  assert.equal(lib.targetMatches('jack', ['jill']), false);
  assert.equal(lib.targetMatches('jack', ['jack', 'jill']), false);
  // Nič sa nedá overiť → radšej neblokovať.
  assert.equal(lib.targetMatches('jack', [null, null]), false);
  assert.equal(lib.targetMatches('jack', []), false);
});

test('rozpoznanie ⋯ menu', () => {
  const label = (b) => b.label;
  const grok = { label: 'Grok actions' };
  const more = { label: 'More' };
  assert.equal(lib.isMoreLabel('More'), true);
  assert.equal(lib.isMoreLabel(' Viac '), true);
  assert.equal(lib.isMoreLabel('Reply'), false);
  assert.equal(lib.pickMoreTrigger([grok, more], label), more);
  assert.equal(lib.pickMoreTrigger([grok, { label: 'Další' }], label).label, 'Další');
  // Fallback: drobná zmena textu labelu.
  const opts = { label: 'More options' };
  assert.equal(lib.pickMoreTrigger([grok, opts], label), opts);
  // Fallback: neznámy label, ale jediný kandidát.
  const only = { label: 'Something new' };
  assert.equal(lib.pickMoreTrigger([only], label), only);
  assert.equal(lib.pickMoreTrigger([{ label: null }], label).label, null);
  // Viac nejednoznačných kandidátov → nehádať.
  assert.equal(lib.pickMoreTrigger([grok, only], label), null);
  assert.equal(lib.pickMoreTrigger([], label), null);
});

test('skóre podozrivých účtov', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const daysAgo = (d) => new Date(now - d * 864e5).toISOString();
  const normal = { created_at: daysAgo(2000), statuses: 5000, followers: 300, following_count: 200 };

  assert.equal(lib.assess('jack', normal, '', now), null);
  assert.equal(lib.assess('jack', null, '', now), null);

  // Generovaný handle = silný signál → červený odznak.
  const gen = lib.assess('Name12345678', normal, '', now);
  assert.deepEqual([...gen], ['automaticky generovaný handle']);
  assert.equal(gen.severe, true);

  // Mladý účet bez fotky.
  const young = lib.assess('jack', { ...normal, created_at: daysAgo(10), statuses: 50, default_avatar: true }, '', now);
  assert.deepEqual([...young], ['bez profilovej fotky', 'účet starý 10 d']);
  assert.equal(young.severe, false);

  // Bez dát z page.js rozhoduje URL avatara.
  assert.deepEqual([...lib.assess('jack', null, 'https://abs.twimg.com/sticky/default_profile_images/x.png', now)],
    ['bez profilovej fotky']);

  // Dva slabé signály = 2 body.
  const weak = lib.assess('jack', { ...normal, created_at: daysAgo(60), followers: 3, following_count: 50 }, '', now);
  assert.deepEqual([...weak], ['účet starý 60 d', '3 followerov']);

  // Jeden slabý signál nestačí.
  assert.equal(lib.assess('jack', { ...normal, followers: 3 }, '', now), null);

  // Spam: veľa postov denne.
  assert.deepEqual([...lib.assess('jack', { ...normal, statuses: 2000 * 200 }, '', now)], ['200 postov denne']);

  // Sledovaný účet nikdy nedostane odznak.
  assert.equal(lib.assess('Name12345678', { ...normal, you_follow: true }, '', now), null);
});
