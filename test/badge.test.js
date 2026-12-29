const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const blob = require('@vercel/blob');
const get = require('../api');
const sync = require('../api/sync');

const script = readFileSync(require.resolve('../scripts/aoc-badge.user.js'), 'utf8');
const year = new Date().getUTCFullYear();
const counts = {};
for (let y = 2015; y <= year; y++) counts[y] = 0;
counts[2015] = 50;
counts[year] = 3;

const originalSecret = process.env.SYNC_SECRET;
const headers = { authorization: 'Bearer test-secret', 'content-type': 'application/json' };
let stored;
let window;

before(async () => {
  const { Window } = await import('happy-dom');
  window = new Window();
});

after(() => window.close());

beforeEach(t => {
  process.env.SYNC_SECRET = 'test-secret';
  stored = null;
  t.mock.method(blob, 'get', async () => stored && {
    stream: new Response(stored).body, blob: { etag: 'v1' },
  });
  t.mock.method(blob, 'put', async (_, body) => { stored = body; });
});

afterEach(() => {
  if (originalSecret === undefined) delete process.env.SYNC_SECRET;
  else process.env.SYNC_SECRET = originalSecret;
});

async function request(handler, options = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; },
    end() {},
  };
  await handler({ method: handler === get ? 'GET' : 'POST', headers, ...options }, res);
  return res;
}

test('no invented zeros before first sync or when Blob is unavailable', async () => {
  assert.equal((await request(get)).statusCode, 503);
  stored = '{}';
  assert.equal((await request(get)).statusCode, 503);
  blob.get.mock.mockImplementation(() => { throw new Error('private details'); });
  const result = await request(get);
  assert.equal(result.statusCode, 503);
  assert.equal(result.headers['Cache-Control'], 'no-store');
  assert.doesNotMatch(JSON.stringify(result.body), /private details/);
});

test('reject incorrect methods, unauthorized and incomplete writes before accessing Blob', async () => {
  assert.equal((await request(get, { method: 'POST' })).statusCode, 405);
  assert.equal((await request(sync, { method: 'GET' })).statusCode, 405);
  assert.equal((await request(sync, { headers: {} })).statusCode, 401);
  assert.equal((await request(sync, { headers: { authorization: 'Bearer bad-secret!' } })).statusCode, 401);
  assert.equal((await request(sync, { headers: { authorization: headers.authorization } })).statusCode, 415);
  const partial = { ...counts };
  delete partial[2018];
  for (const body of [null, [], {}, partial, { 2015: 1 }, { ...counts, allStars: 100 },
    ...[-1, 51, 1.5, '3*', null].map(value => ({ ...counts, 2016: value }))]) {
    assert.equal((await request(sync, { body })).statusCode, 400);
  }
  delete process.env.SYNC_SECRET;
  assert.equal((await request(sync, { body: counts })).statusCode, 503);
  assert.equal(blob.get.mock.callCount(), 0);
  assert.equal(blob.put.mock.callCount(), 0);
});

test('skip duplicates and prevent stale or concurrent writes', async () => {
  stored = JSON.stringify(counts);
  assert.deepEqual((await request(sync, { body: counts })).body, { updated: false });
  const stale = { ...counts, 2015: 49, 2016: 2 };
  assert.equal((await request(sync, { body: stale })).statusCode, 409);
  assert.equal(blob.put.mock.callCount(), 0);
  const next = { ...counts, 2016: 1 };
  assert.equal((await request(sync, { body: next })).body.updated, true);
  assert.equal(blob.put.mock.calls[0].arguments[2].ifMatch, 'v1');
  blob.put.mock.mockImplementation(() => { throw new blob.BlobPreconditionFailedError(); });
  assert.equal((await request(sync, { body: { ...next, 2016: 2 } })).statusCode, 409);
  assert.deepEqual(JSON.parse(stored), next);
});

const events = '<header><div class="user">player</div></header><main>' +
  Object.entries(counts).reverse().map(([y, stars]) =>
    `<div class="eventlist-event"><a href="/${+y === year ? '' : y}">[${y}]</a> ` +
    (stars ? `<span class="star-count">${stars}*</span>` : '') + '</div>'
  ).join('') + '</main>';

function browser(page = events) {
  const { DOMParser } = window;
  const values = new Map();
  const menus = {};
  const prompts = ['https://example.vercel.app/', 'test-secret'];
  const posts = [];
  const context = {
    location: { pathname: '/events' },
    document: new DOMParser().parseFromString(page, 'text/html'),
    DOMParser, prompt: () => prompts.shift(), alert() {}, console: { warn() {} },
    GM_getValue: (key, fallback) => values.get(key) ?? fallback,
    GM_setValue: (key, value) => values.set(key, value),
    GM_registerMenuCommand: (name, callback) => { menus[name] = callback; },
    GM: { async xmlHttpRequest(options) {
      posts.push(options);
      const result = await request(sync, {
        method: options.method, body: JSON.parse(options.data),
        headers: { authorization: options.headers.Authorization, 'content-type': options.headers['Content-Type'] },
      });
      return { status: result.statusCode, response: result.body };
    } },
  };
  const visit = () => vm.runInNewContext(script, context);
  visit();
  return { context, values, menus, posts, visit };
}

test('configuration syncs only counts and GET preserves the Shields.io contract', async () => {
  const { menus, posts, visit } = browser();
  await menus['Configure badge sync']();
  assert.equal(posts[0].url, 'https://example.vercel.app/api/sync');
  assert.equal(posts[0].anonymous, true);
  assert.equal(posts[0].redirect, 'error');
  assert.deepEqual(JSON.parse(posts[0].data), counts);
  assert.equal(blob.put.mock.calls[0].arguments[0], 'stars.json');
  assert.equal(blob.put.mock.calls[0].arguments[2].access, 'private');
  const result = await request(get);
  assert.match(result.headers['Cache-Control'], /s-maxage=3600/);
  const expected = Object.fromEntries(Object.entries(counts).map(([y, n]) => [y, n + '*']));
  assert.deepEqual(result.body, { ...expected, allStars: '53*' });
  await visit();
  assert.equal(posts.length, 1);
});

test('handle non-breaking spaces and skip the total row', async () => {
  const page = events
    .replace('50*', '50&nbsp;*')
    .replace('3*</span>', '3*</span>&nbsp;/&nbsp;24*')
    .replace('</main>', '<div class="eventlist-event">Total stars: <span class="star-count">53*</span></div></main>');
  const { menus, posts } = browser(page);
  await menus['Configure badge sync']();
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].data), counts);
});

test('the 2026 Events layout syncs 536 earned stars without counting the maxima', async () => {
  const page = '<header><div class="user">player</div></header><main>' +
    Object.keys(counts).reverse().map(y => {
      const earned = y === '2026' ? 12 : y === '2025' ? 24 : y < 2025 ? 50 : 0;
      const limit = y >= 2025 ? 24 : 50;
      return `<div class="eventlist-event"><a href="/${+y === year ? '' : y}">[${y}]</a> ` +
        `<span class="star-count">${earned}*</span> <span> / ${limit}*</span></div>`;
    }).join('') + '<p>Total stars: <span class="star-count">536*</span></p></main>';
  const { menus, posts } = browser(page);
  await menus['Configure badge sync']();
  assert.equal(posts.length, 1);
  const result = await request(get);
  assert.equal(result.body[2026], '12*');
  assert.equal(result.body[2025], '24*');
  assert.equal(result.body[2015], '50*');
  assert.equal(result.body.allStars, '536*');
});

test('a maximum alone is never used as the earned count', async () => {
  const { menus, posts } = browser(events.replace('[2016]</a>', '[2016]</a> / 50*'));
  await menus['Configure badge sync']();
  assert.deepEqual(JSON.parse(posts[0].data), counts);
});

test('malformed star counts, duplicate and missing years prevent the first upload', async () => {
  for (const page of [
    events.replace('50*', '??'),
    events.replace('50*', '50* / 24*'),
    events.replace('50*', '50* / ??'),
    events.replace('[2016]', '[2015]'),
    events.replace('<a href="/2016">[2016]</a>', ''),
  ]) {
    const { menus, posts } = browser(page);
    await menus['Configure badge sync']();
    assert.equal(posts.length, 0);
  }
});

test('answer pages refresh immediately, without syncing logged-out or malformed pages', async () => {
  const { context, menus, posts, visit, values } = browser();
  await menus['Configure badge sync']();
  context.location.pathname = '/' + year + '/day/2';
  let fetches = 0;
  let html;
  context.fetch = async url => { fetches++; return new Response(url === '/events' ? html : ''); };
  await visit();
  assert.equal(fetches, 0);
  context.location.pathname += '/answer';
  for (html of [events.replace('class="user"', ''), events.replace('50*', '??'), '<main></main>']) {
    await visit();
  }
  assert.equal(posts.length, 1);
  html = events.replace('3*', '4*');
  values.get('config').secret = 'wrong';
  await visit();
  assert.equal(JSON.parse(values.get('lastSynced'))[year], 3);
  values.get('config').secret = 'test-secret';
  await visit();
  assert.equal((await request(get)).body.allStars, '54*');
});
