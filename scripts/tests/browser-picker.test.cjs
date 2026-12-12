// Pure JS picker regressions with a small DOM test double. Not a real WebView/UI test.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.resolve(__dirname, '../../app/src/main/assets/browser/element-picker.js'), 'utf8');
function fixture() {
  const nodes = [];
  class Element {
    constructor(tag, id = '', classes = []) { this.localName = tag; this.id = id; this.classList = classes; this.children = []; this.parentElement = null; this.style = {}; this.listeners = {}; this.textContent = ''; nodes.push(this); }
    get isConnected() { return this === root || !!this.parentElement?.isConnected; }
    append(...elements) { for (const el of elements) { el.remove(); this.children.push(el); el.parentElement = this; } }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(el => el !== this); this.parentElement = null; }
    setAttribute(name, value) { this[name] = value; }
    getAttribute(name) { return this[name] ?? null; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    getBoundingClientRect() { return { left: 10, top: 20, width: 100, height: 50 }; }
  }
  const root = new Element('html'), body = new Element('body'); root.append(body);
  const article = new Element('article', 'content'), ad = new Element('div', 'advert'), link = new Element('a', 'adlink'), text = new Element('p', 'story');
  body.append(article); article.append(ad, text); ad.append(link);
  function match(node, token) {
    const nth = token.match(/:nth-of-type\((\d+)\)/); token = token.replace(/:nth-of-type\(\d+\)/, '');
    if (nth && node.parentElement?.children.filter(el => el.localName === node.localName).indexOf(node) !== Number(nth[1]) - 1) return false;
    const attr = token.match(/\[([\w-]+)="([\w-]+)"\]$/);
    if (attr && node.getAttribute(attr[1]) !== attr[2]) return false;
    if (attr) token = token.slice(0, -attr[0].length);
    if (token === '*') return true;
    if (token === '[class]') return node.classList.length > 0;
    if (token.startsWith('#')) return node.id === token.slice(1);
    const [tag, ...classes] = token.split('.');
    return (!tag || node.localName === tag) && classes.every(cls => node.classList.includes(cls));
  }
  function query(selector) {
    if (selector === '[') throw new Error('Invalid selector');
    return nodes.filter(node => node.isConnected && selector.split(',').some(part => {
      const chain = part.trim().split(/\s*>\s*/).reverse(); let current = node;
      return chain.every(token => { if (!current || !match(current, token)) return false; current = current.parentElement; return true; });
    }));
  }
  let hit = link;
  const listeners = new Set();
  const window = { addEventListener: (name, fn) => listeners.add(fn), removeEventListener: (name, fn) => listeners.delete(fn) }; window.top = window;
  const document = { documentElement: root, body, compatMode: 'CSS1Compat', contentType: 'text/html', createElement: tag => new Element(tag), querySelectorAll: query, elementFromPoint: () => hit };
  const context = vm.createContext({ window, document, DOMTokenList: Array, location: { protocol: 'https:', hostname: 'news.example' }, CSS: { escape: value => value }, requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
  const install = vm.runInContext(source, context);
  const loaded = install('picker', [], 'news.example');
  function tap(node) {
    hit = node;
    const shield = root.children.find(el => el['aria-label']);
    const event = { clientX: 10, clientY: 10, stopImmediatePropagation() {}, preventDefault() {} };
    shield.listeners.pointerdown(event); shield.listeners.pointerup(event);
    return window.picker.state();
  }
  return { window, root, body, article, ad, link, text, nodes, Element, install, context, loaded, tap, listeners, api: window.picker, query };
}

test('install is main-document/host restricted and idempotent', () => {
  const f = fixture(); assert.equal(f.loaded, true);
  assert.equal(f.install('other', [], 'other.example'), false);
  assert.equal(f.install('picker', ['#advert'], 'news.example'), true);
  assert.equal(f.root.children.filter(el => el.localName === 'style').length, 2);
  f.window.top = {}; assert.equal(f.install('child', [], 'news.example'), false);
});
test('tap chooses exact element, expand and shrink follow ancestors', () => {
  const f = fixture(); f.api.start();
  assert.equal(f.tap(f.link).selector, '#adlink');
  assert.equal(f.api.adjust(1).selector, '#advert');
  assert.equal(f.api.adjust(-1).selector, '#adlink');
  f.api.adjust(100); assert.equal(f.api.state().selector, '#content');
  assert.equal(f.api.state().canExpand, false);
});
test('positional fallback actually targets selected nested sibling', () => {
  const f = fixture();
  f.link.id = ''; f.ad.id = ''; f.article.id = '';
  const another = new f.Element('article'), anotherAd = new f.Element('div'), anotherLink = new f.Element('a');
  f.body.append(another); another.append(anotherAd); anotherAd.append(anotherLink);
  f.api.start(); const state = f.tap(anotherLink);
  assert.deepEqual(f.query(state.selector), [anotherLink]);
  assert.match(state.warning, /位置/);
});
test('a stable ancestor beats a currently unique position after a sibling is inserted', () => {
  const f = fixture();
  const rail = new f.Element('section', 'rail'), feed = new f.Element('section', 'feed');
  const headline = new f.Element('div'), advert = new f.Element('div', '', ['tile']);
  const story = new f.Element('div', '', ['tile']);
  f.body.append(rail, feed); rail.append(headline, advert); feed.append(story);
  f.api.start(); const { selector, warning } = f.tap(advert);
  assert.equal(selector, '#rail > div.tile'); assert.equal(warning, '');
  rail.append(new f.Element('div'), headline, advert); feed.append(new f.Element('div'), story);
  assert.deepEqual(f.query(selector), [advert]);
  assert.equal(f.api.preview().preview, true);
  assert.equal(f.api.confirmPreview(selector).valid, true);
});
test('stable slot attributes distinguish identical siblings without storing transient attributes', () => {
  const f = fixture();
  const story = new f.Element('div', '', ['tile']), advert = new f.Element('div', '', ['tile', 'css-auto']);
  story.setAttribute('data-slot', 'story');
  advert.setAttribute('data-ad-slot', 'session123456'); advert.setAttribute('data-slot', 'sponsor');
  advert.setAttribute('data-test', 'https://example.test/page');
  f.article.append(story, advert);
  f.api.start(); const { selector, warning } = f.tap(advert);
  assert.equal(selector, 'div.tile[data-slot="sponsor"]'); assert.equal(warning, '');
  f.article.append(new f.Element('div'), story, advert);
  assert.deepEqual(f.query(selector), [advert]);
  f.api.preview();
  story.setAttribute('data-slot', 'sponsor');
  assert.equal(f.api.confirmPreview(selector).valid, false);
});
test('large ambiguous sibling sets cannot silently create a broad filter', () => {
  const f = fixture();
  const cards = Array.from({ length: 520 }, (_, i) => new f.Element('div', '', [i < 2 ? 'tile' : 'card']));
  f.article.append(...cards);
  const doc = f.context.document, query = doc.querySelectorAll;
  let scans = 0;
  doc.querySelectorAll = selector => { scans++; return query(selector); };
  f.api.start(); const picked = f.tap(cards[1]);
  assert.ok(scans <= 10);
  assert.equal(picked.count, 0); assert.equal(picked.selector, '');
  assert.match(picked.warning, /定位/);
  assert.equal(f.api.preview().preview, false);
});
test('preview cancel restores temporary style while preserving permanent rules', () => {
  const f = fixture(); f.api.apply(['#advert']); f.api.start(); f.tap(f.text);
  assert.equal(f.api.preview().preview, true);
  const styles = f.root.children.filter(el => el.localName === 'style');
  assert.match(styles[1].textContent, /#story/);
  f.api.stop(); assert.equal(styles[1].textContent, ''); assert.match(styles[0].textContent, /#advert/);
  assert.equal(f.root.children.some(el => el['aria-label']), false); assert.equal(f.listeners.size, 0);
});
test('roots, CSS injection and invalid selectors cannot be previewed', () => {
  const f = fixture();
  for (const selector of ['html', 'body', '*', '#story,body', '.ad{color:red}', '.ad;body', '@import url(x)', '[']) {
    assert.equal(f.api.inspect(selector).valid, false, selector);
  }
  f.api.start(); f.api.edit('body'); assert.equal(f.api.preview().preview, false);
});
test('dynamic future matches retain CSS and clearing rules restores stylesheet', () => {
  const f = fixture(); f.api.apply(['.future-ad']);
  const sheet = f.root.children.find(el => el.localName === 'style');
  assert.match(sheet.textContent, /\.future-ad/); assert.match(sheet.textContent, /:not\(html\):not\(body\)/);
  f.api.apply([]); assert.equal(sheet.textContent, '');
});
test('removed selection cannot be saved as stale preview', () => {
  const f = fixture(); f.api.start(); f.tap(f.link); f.api.preview(); f.link.remove();
  const state = f.api.state(); assert.equal(state.preview, false); assert.equal(state.selector, ''); assert.equal(state.count, 0);
});
test('editing a selector clears preview and prevents a stale save', () => {
  const f = fixture(); f.api.start(); f.tap(f.link); f.api.preview();
  const state = f.api.edit('#story'); assert.equal(state.preview, false); assert.equal(state.count, 1);
});
test('repeated picker activation leaves a single shield and cancels navigation clicks', () => {
  const f = fixture(); f.api.start(); f.api.start();
  const shields = f.root.children.filter(el => el['aria-label']); assert.equal(shields.length, 1);
  let prevented = false, stopped = false;
  shields[0].listeners.click({ preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; } });
  assert.equal(prevented, true); assert.equal(stopped, true);
});

test('saving validates the actual preview nodes even when a replacement reuses the selector', () => {
  const f = fixture(); f.api.start(); f.tap(f.link); f.api.preview();
  assert.equal(f.api.confirmPreview('#adlink').valid, true);
  f.link.remove(); f.ad.append(new f.Element('a', 'adlink'));
  assert.equal(f.api.confirmPreview('#adlink').valid, false);
  assert.equal(f.api.state().preview, false);
  assert.equal(f.api.state().count, 0);
});
test('a changed match count or a cancelled preview cannot be committed', () => {
  const f = fixture(); f.api.start(); f.tap(f.link); f.api.preview();
  f.ad.append(new f.Element('a', 'adlink'));
  assert.equal(f.api.confirmPreview('#adlink').valid, false);
  f.tap(f.text); f.api.preview(); f.api.stop();
  assert.equal(f.api.confirmPreview('#story').valid, false);
});

test('preview locks the target until the user explicitly returns', () => {
  const f = fixture(); f.api.start(); f.tap(f.link); f.api.preview();
  assert.equal(f.tap(f.text).selector, '#adlink');
  assert.equal(f.api.adjust(1).selector, '#adlink');
  assert.equal(f.api.confirmPreview('#adlink').valid, true);
  assert.equal(f.api.preview().preview, false);
  assert.equal(f.tap(f.text).selector, '#story');
  assert.equal(f.tap(f.body).selector, '');
});
test('scrolling back to the starting point, pinching and secondary clicks do not select', () => {
  const f = fixture(); f.api.start();
  const events = f.root.children.find(el => el['aria-label']).listeners;
  const tap = { clientX: 0, clientY: 0, pointerId: 1, stopImmediatePropagation() {} };
  events.pointerdown(tap); events.pointermove({ ...tap, clientY: 50 }); events.pointerup(tap);
  assert.equal(f.api.state().count, 0);
  events.pointerdown(tap); events.pointerdown({ ...tap, isPrimary: false, pointerId: 2 }); events.pointerup(tap);
  assert.equal(f.api.state().count, 0);
  events.pointerdown({ ...tap, button: 2 }); events.pointerup(tap);
  assert.equal(f.api.state().count, 0);
});
test('reuse checks the actual document and styles, including after a page rewrites them', () => {
  const f = fixture();
  const doc = f.context.document;
  const originalQuery = doc.querySelectorAll;
  let scans = 0;
  doc.querySelectorAll = selector => { scans++; return originalQuery(selector); };
  f.api.apply(['#advert']);
  assert.equal(scans, 1);
  assert.equal(f.api.current('news.example'), true);
  assert.equal(f.api.current('other.example'), false);
  assert.equal(scans, 1);
  const style = f.root.children.find(item => item.localName === 'style');
  style.textContent = '';
  assert.equal(f.api.current('news.example'), false);
  f.install('picker', ['#advert'], 'news.example');
  assert.match(style.textContent, /#advert/);
  style.remove();
  assert.equal(f.api.current('news.example'), false);
  f.install('picker', ['#advert'], 'news.example');
  assert.equal(f.window.picker.current('news.example'), true);
  assert.equal(f.root.children.filter(item => item.localName === 'style').length, 2);
  doc.readyState = 'complete';
  assert.equal(f.window.picker.current('news.example'), false);
});
test('one unique tap scans once, preview and commit still revalidate separately', () => {
  const f = fixture();
  const doc = f.context.document;
  const originalQuery = doc.querySelectorAll;
  let scans = 0;
  doc.querySelectorAll = selector => { scans++; return originalQuery(selector); };
  f.api.start(); f.tap(f.link); assert.equal(scans, 1);
  f.api.preview(); assert.equal(scans, 2);
  f.api.confirmPreview('#adlink'); assert.equal(scans, 3);
});
test('large class lists use a single fresh scan, keeping future matches and the original rule order', () => {
  const f = fixture(), calls = [];
  f.context.document.querySelectorAll = selector => { calls.push(selector); return f.query(selector); };
  const rules = Array.from({ length: 500 }, (_, i) => (i % 2 ? 'div' : '') + '.ad' + i);
  f.ad.classList = ['banner', 'ad1', 'ad2'];
  f.api.apply(rules);
  assert.deepEqual(calls, ['[class], set, animate']);
  const sheet = f.root.children.find(node => node.localName === 'style');
  assert.deepEqual(sheet.textContent.split('\n').map(line => line.match(/^:is\(([^)]+)\)/)[1]), rules);
  calls.length = 0;
  const mixed = [...rules.slice(4), '#advert', 'div.banner.ad1', '[', '.ad{color:red}'];
  f.api.apply(mixed);
  assert.deepEqual(calls, ['[class], set, animate', '#advert', 'div.banner.ad1', '[']);
  assert.match(sheet.textContent, /#advert/);
  assert.doesNotMatch(sheet.textContent, /:is\(div\.ad1\)|color:red|:is\(\[\)/);
});
test('batch checks respect root protection, 200 matches, narrower tags and DOM changes', () => {
  const f = fixture(), sheet = f.root.children.find(node => node.localName === 'style');
  const rules = [...Array.from({ length: 300 }, (_, i) => '.ad' + i), '.page', '.shell', 'div.shell', '.dense', 'p.dense'];
  f.root.classList = ['page']; f.body.classList = ['shell'];
  f.article.append(...Array.from({ length: 200 }, () => new f.Element('div', '', ['dense'])));
  f.api.apply(rules);
  assert.doesNotMatch(sheet.textContent, /:is\(\.(page|shell)\)/);
  assert.match(sheet.textContent, /:is\(div\.shell\)/);
  assert.match(sheet.textContent, /:is\(\.dense\)/);
  f.article.append(new f.Element('p', '', ['dense']));
  f.api.apply(rules);
  assert.doesNotMatch(sheet.textContent, /:is\(\.dense\)/);
  assert.match(sheet.textContent, /:is\(p\.dense\)/);
});
test('quirks mode, XML, animated SVG classes and shadowed class lists use ordinary selector checks', () => {
  const f = fixture(), doc = f.context.document, calls = [];
  doc.querySelectorAll = selector => { calls.push(selector); return f.query(selector); };
  const rules = Array.from({ length: 300 }, (_, i) => '.ad' + i);
  doc.compatMode = 'BackCompat'; f.api.apply(rules);
  assert.deepEqual(calls, rules);
  calls.length = 0;
  doc.compatMode = 'CSS1Compat'; doc.contentType = 'application/xhtml+xml'; f.api.apply(rules);
  assert.deepEqual(calls, rules);
  calls.length = 0;
  doc.contentType = 'text/html';
  const animation = new f.Element('set');
  animation.setAttribute('attributeName', 'class'); f.article.append(animation);
  f.api.apply(rules);
  assert.deepEqual(calls, ['[class], set, animate', ...rules]);
  calls.length = 0;
  animation.remove(); f.ad.classList = { length: 1, includes: name => name === 'ad2' };
  f.api.apply(rules);
  assert.deepEqual(calls, ['[class], set, animate', ...rules]);
});
