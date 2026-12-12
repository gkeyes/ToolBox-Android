import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { source, loadScripts } from './helpers.mjs';

const FEED = '<rss version="2.0"><channel><title>Routed</title><item><title>x</title></item></channel></rss>';
const MINIFLUX = 'https://reader.example.com';

// Boots index.html + the tool's scripts in jsdom against a fake ToolBox host.
async function boot({ storage = {}, secure = {}, responses = {} } = {}) {
  const dom = new JSDOM(source('index.html'), { url: 'https://tool.invalid/index.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const log = { get: [], removed: [], requests: [] };
  const streams = new Map();
  let nextStream = 1;
  window.structuredClone = structuredClone;
  window.TextDecoder = TextDecoder;
  window.ToolBox = {
    ready: async () => {},
    storage: {
      get: async key => { log.get.push(key); return storage[key] ?? null; },
      set: async (key, value) => { storage[key] = value; },
      remove: async key => { log.removed.push(key); delete storage[key]; },
      secure: {
        get: async key => secure[key] ?? null,
        set: async (key, value) => { secure[key] = value; },
        remove: async key => { delete secure[key]; }
      }
    },
    clipboard: { writeText: async text => { log.copied = text; } },
    network: {
      async openStream(request) {
        log.requests.push(request);
        const reply = responses[request.method + ' ' + request.url] || { status: 404, body: '' };
        const id = 'stream-' + nextStream++;
        streams.set(id, Buffer.from(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)));
        return { streamId: id, status: reply.status || 200, headers: { 'X-ToolBox-Final-URL': request.url } };
      },
      async readStream(id) { return { data: Array.from(streams.get(id)), done: true }; },
      async cancelStream() {}
    }
  };
  for (const name of ['core.js', 'network.js', 'miniflux.js', 'rules.js', 'app.js']) window.eval(source(name));
  await settle(window);
  return { window, $: id => window.document.getElementById(id), log, storage };
}
async function settle(window, rounds = 20) {
  for (let i = 0; i < rounds; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => window.requestAnimationFrame(resolve));
  }
}

test('startup deletes the obsolete Radar v1 cache key without reading it', async () => {
  const { log, storage } = await boot({ storage: { 'rss-scout.radar.v1': { base: 'https://rsshub.app', rules: [{ host: 'a.com', source: '/', target: '/a' }] } } });
  assert.deepEqual(log.removed, ['rss-scout.radar.v1']);
  assert.equal(log.get.includes('rss-scout.radar.v1'), false);
  assert.equal('rss-scout.radar.v1' in storage, false);
});

test('subscribing a URL that carries the RSSHub key asks first and only then sends it to Miniflux', async () => {
  const feedUrl = 'https://rsshub.example/routed/1?key=hub-secret';
  const { window, $, log } = await boot({
    storage: { 'rss-scout.settings.v1': { hubBase: 'https://rsshub.example', useRadar: false, checkHome: false } },
    secure: {
      'rss-scout.miniflux.v1': { base: MINIFLUX, token: 'tok' },
      'rss-scout.hub-auth.v1': { base: 'https://rsshub.example', key: 'hub-secret' }
    },
    responses: {
      ['GET ' + feedUrl]: { body: FEED },
      ['GET ' + MINIFLUX + '/v1/feeds']: { body: [] },
      ['POST ' + MINIFLUX + '/v1/feeds']: { status: 201, body: { feed_id: 9 } }
    }
  });
  $('url').value = feedUrl;
  $('search-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await settle(window);
  const subscribe = $('results').querySelector('button.subscribe');
  assert.equal(subscribe.textContent, '订阅 Miniflux');
  subscribe.click();
  await settle(window);
  assert.equal($('confirm-modal').hidden, false);
  assert.match($('confirm-message').textContent, /Miniflux 服务器/);
  assert.equal(log.requests.some(r => r.url.startsWith(MINIFLUX)), false);

  $('confirm-action').click();
  await settle(window);
  const post = log.requests.find(r => r.method === 'POST');
  assert.equal(JSON.parse(post.body).feed_url, feedUrl);
  assert.equal($('results').querySelector('button.subscribe').textContent, '已订阅');
});

test('subscribing a URL without credentials does not ask', async () => {
  const feedUrl = 'https://example.com/feed.xml';
  const { window, $, log } = await boot({
    storage: { 'rss-scout.settings.v1': { useRadar: false, checkHome: false } },
    secure: { 'rss-scout.miniflux.v1': { base: MINIFLUX, token: 'tok' } },
    responses: {
      ['GET ' + feedUrl]: { body: FEED },
      ['GET ' + MINIFLUX + '/v1/feeds']: { body: [] },
      ['POST ' + MINIFLUX + '/v1/feeds']: { status: 201, body: { feed_id: 3 } }
    }
  });
  $('url').value = feedUrl;
  $('search-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await settle(window);
  $('results').querySelector('button.subscribe').click();
  await settle(window);
  assert.equal($('confirm-modal').hidden, true);
  assert.equal(log.requests.filter(r => r.method === 'POST').length, 1);
});

for (const name of ['api_key', 'password', 'secret', 'signature', 'sig']) {
  test(`subscribing a URL with a ${name} parameter asks first`, async () => {
    const feedUrl = `https://example.com/feed.xml?${name}=s3cret`;
    const { window, $, log } = await boot({
      storage: { 'rss-scout.settings.v1': { useRadar: false, checkHome: false } },
      secure: { 'rss-scout.miniflux.v1': { base: MINIFLUX, token: 'tok' } },
      responses: {
        ['GET ' + feedUrl]: { body: FEED },
        ['GET ' + MINIFLUX + '/v1/feeds']: { body: [] },
        ['POST ' + MINIFLUX + '/v1/feeds']: { status: 201, body: { feed_id: 4 } }
      }
    });
    $('url').value = feedUrl;
    $('search-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await settle(window);
    $('results').querySelector('button.subscribe').click();
    await settle(window);
    assert.equal($('confirm-modal').hidden, false);
    assert.equal(log.requests.some(r => r.url.startsWith(MINIFLUX)), false);
  });
}

test('copying a URL whose credential parameter name is percent-encoded warns about it', async () => {
  const feedUrl = 'https://example.com/feed.xml?%73ecret=s3cret';
  const { window, $, log } = await boot({
    storage: { 'rss-scout.settings.v1': { useRadar: false, checkHome: false } },
    responses: { ['GET ' + feedUrl]: { body: FEED } }
  });
  $('url').value = feedUrl;
  $('search-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await settle(window);
  $('results').querySelector('button[aria-label="复制链接"]').click();
  await settle(window);
  assert.equal(log.copied, feedUrl);
  assert.match($('toast').textContent, /鉴权参数/);
});

test('index.html declares a CSP that its own markup satisfies', () => {
  const html = source('index.html');
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1] || '';
  for (const directive of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "object-src 'none'", "base-uri 'none'"]) {
    assert.ok(csp.split(/;\s*/).includes(directive), directive);
  }
  assert.equal(/'unsafe-(?:inline|eval)'/.test(csp), false);
  // No inline script, inline style block or style attribute that the policy would block.
  assert.equal(/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), false);
  assert.equal(/<style\b|\sstyle=/i.test(html), false);
});

test('a stray keystroke in the RSSHub address keeps the saved instance key', async () => {
  const secure = { 'rss-scout.hub-auth.v1': { base: 'https://rsshub.app', key: 'saved-key' } };
  const { window, $ } = await boot({ secure });
  $('edit-hub').click();
  assert.equal($('hub-key').value, 'saved-key');
  const type = value => { $('rsshub-base').value = value; $('rsshub-base').dispatchEvent(new window.Event('input')); };
  type('https://rsshub.appx');
  assert.equal($('hub-key').value, '');
  type('https://rsshub.app');
  assert.equal($('hub-key').value, 'saved-key');
  $('hub-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await settle(window);
  assert.deepEqual(secure['rss-scout.hub-auth.v1'], { base: 'https://rsshub.app', key: 'saved-key' });
});

test('a key typed with no saved auth does not follow the RSSHub address to another instance', async () => {
  const secure = {};
  const { window, $ } = await boot({ secure });
  $('edit-hub').click();
  const type = (id, value) => { $(id).value = value; $(id).dispatchEvent(new window.Event('input')); };
  type('hub-key', 'typed-key');
  type('rsshub-base', 'https://other.example.com');
  assert.equal($('hub-key').value, '');
  type('rsshub-base', 'https://rsshub.app');
  assert.equal($('hub-key').value, '');
  type('rsshub-base', 'https://other.example.com');
  $('hub-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await settle(window);
  assert.equal('rss-scout.hub-auth.v1' in secure, false);
});

test('a new key replacing the saved one is dropped on another address; the saved key returns only on its own', async () => {
  const secure = { 'rss-scout.hub-auth.v1': { base: 'https://rsshub.app', key: 'saved-key' } };
  const { window, $ } = await boot({ secure });
  $('edit-hub').click();
  const type = (id, value) => { $(id).value = value; $(id).dispatchEvent(new window.Event('input')); };
  type('hub-key', 'new-key');
  type('rsshub-base', 'https://other.example.com');
  assert.equal($('hub-key').value, '');
  type('rsshub-base', 'https://rsshub.app/');
  assert.equal($('hub-key').value, 'saved-key');
  // A key typed for the other address is kept while the address stays put, and is saved for that address.
  type('rsshub-base', 'https://other.example.com');
  type('hub-key', 'other-key');
  type('rsshub-base', 'https://other.example.com/');
  assert.equal($('hub-key').value, 'other-key');
  $('hub-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await settle(window);
  // The stored object comes from the jsdom realm, so compare its fields rather than its prototype.
  assert.deepEqual({ ...secure['rss-scout.hub-auth.v1'] }, { base: 'https://other.example.com', key: 'other-key' });
});

test('a rule cache missing one half says so in the summary', async () => {
  const rules = loadScripts(['core.js', 'rules.js']).RSSScoutRules;
  const sourceKey = rules.sourceKey({ hubBase: 'https://rsshub.app', ruleMode: 'auto', ruleUrl: '', usePrivateRules: true,
    privateRuleUrl: 'https://raw.githubusercontent.com/gkeyes/ToolBox-Android/refs/heads/main/examples/rss-scout/private-rules.json' });
  const cache = { sourceKey, rules: [{ host: 'example.com', source: '/', target: '/x' }], at: 1, skipped: 0, source: 'GitHub 官方构建' };
  const partial = await boot({ storage: { 'rss-scout.radar.v2': { ...cache, partial: 'private' } } });
  assert.match(partial.$('hub-summary').textContent, /1 个匹配项（缺私人规则，下次探测时重试）/);
  const complete = await boot({ storage: { 'rss-scout.radar.v2': { ...cache, partial: '' } } });
  assert.match(complete.$('hub-summary').textContent, /1 个匹配项$/);
});

for (const sensitive of [false, true]) {
  test('NextFlux handoff only copies the chosen feed, with confirmation for credentials · ' + sensitive, async () => {
    const feedUrl = 'https://example.com/feed.xml?' + (sensitive ? '%6Bey=private-value' : 'lang=zh');
    const { window, $, log } = await boot({
      storage: { 'rss-scout.settings.v1': { useRadar: false, checkHome: false } },
      responses: { ['GET ' + feedUrl]: { body: FEED } },
    });
    $('url').value = feedUrl;
    $('search-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await settle(window);
    const calls = log.requests.length;
    $('results').querySelector('button[aria-label="更多操作"]').click();
    const button = [...$('feed-detail').querySelectorAll('button')].find(el => el.textContent === '复制给 NextFlux');
    assert.equal(log.copied, undefined);
    button.click();
    if (sensitive) {
      assert.equal($('confirm-modal').hidden, false);
      assert.equal(log.copied, undefined);
      assert.doesNotMatch($('confirm-modal').textContent + $('feed-detail').textContent, /private-value/);
      $('confirm-action').click();
    }
    await settle(window, 2);
    assert.equal(log.copied, feedUrl);
    assert.equal(log.requests.length, calls);
    assert.match($('toast').textContent, /NextFlux.*粘贴订阅链接/);
    window.close();
  });
}
