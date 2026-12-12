/* Original ToolBox picker. No extension code or privileged page-to-native bridge. */
(function installToolBoxFilter(key, selectors, expectedHost) {
    'use strict';
    if (window.top !== window || !/^https?:$/.test(location.protocol) || location.hostname.toLowerCase().replace(/\.$/, '') !== expectedHost) return false;
    if (window[key]?.attached?.(expectedHost)) { window[key].apply(selectors); return true; }
    window[key]?.destroy?.();
    const root = document.documentElement;
    if (!root) return false;
    const permanent = document.createElement('style');
    const temporary = document.createElement('style');
    root.append(permanent, temporary);
    let shield = null, outline = null, target = null, chain = [], depth = 0;
    let draft = '', matches = 0, warning = '', preview = false, active = false, frame = 0, down = null;
    const own = node => node === permanent || node === temporary || node === shield || node === outline;
    const MAX_MATCHES = 200;
    const allowed = selector => typeof selector === 'string' && selector.length > 0 && selector.length <= 1024 && !/[{};@\x00\r\n]/.test(selector) && !selector.includes('/*') && !selector.includes('*/');
    let previewNodes = [];
    let appliedBody = null, appliedState = '', appliedCSS = '';
    function attached(host) {
        return host === expectedHost && window.top === window && root === document.documentElement &&
            /^https?:$/.test(location.protocol) && location.hostname.toLowerCase().replace(/\.$/, '') === expectedHost &&
            permanent.isConnected && temporary.isConnected;
    }
    function current(host) {
        return attached(host) && document.body === appliedBody && document.readyState === appliedState &&
            permanent.textContent === appliedCSS;
    }
    function inspect(selector, capture) {
        if (!allowed(selector)) return { valid: false, count: 0, message: '请输入有效的 CSS 选择器，不支持样式或脚本。' };
        try {
            let count = 0;
            const selected = capture ? [] : null;
            for (const node of document.querySelectorAll(selector)) {
                if (own(node)) continue;
                count++;
                if (node === root || node === document.body) return { valid: false, count, message: '不能隐藏整个页面，请缩小范围。' };
                if (count > MAX_MATCHES) return { valid: false, count, message: '匹配超过 200 处，请缩小范围。' };
                selected?.push(node);
            }
            if (capture) capture(selected);
            return { valid: true, count, message: count ? '' : '当前页面没有匹配，保存后将在匹配的页面生效。' };
        } catch (_) { return { valid: false, count: 0, message: '选择器语法无效。' }; }
    }
    // Only for large batches. In standards-mode HTML a class count is an upper
    // bound for tag.class matches. Ambiguous cases still use the CSS engine.
    function verifiedClasses(list) {
        const threshold = 256;
        if (list.length < threshold || document.compatMode !== 'CSS1Compat' || document.contentType !== 'text/html') return null;
        const simple = new Map(), counts = new Map();
        for (const selector of list) {
            if (!allowed(selector)) continue;
            const match = /^(?:[a-z][a-z0-9-]*)?\.([a-zA-Z_][\w-]*)$/.exec(selector);
            if (!match) continue;
            simple.set(selector, match[1]);
            counts.set(match[1], 0);
        }
        if (simple.size < threshold) return null;
        const body = document.body;
        for (const node of document.querySelectorAll('[class], set, animate')) {
            if (own(node)) continue;
            // SVG animations can change CSS matches without changing classList.
            if (node.localName === 'set' || node.localName === 'animate') return null;
            const classes = node.classList;
            // A form control named 'classList' can shadow the DOM property.
            if (!(classes instanceof DOMTokenList)) return null;
            for (let i = 0, n = classes.length; i < n; i++) {
                const name = classes[i], count = counts.get(name);
                if (count === undefined || count > MAX_MATCHES) continue;
                counts.set(name, node === root || node === body ? MAX_MATCHES + 1 : count + 1);
            }
        }
        for (const [selector, name] of simple) if (counts.get(name) > MAX_MATCHES) simple.delete(selector);
        return simple;
    }
    function apply(list) {
        const verified = verifiedClasses(list);
        const css = list.filter(selector => verified?.has(selector) || inspect(selector).valid)
            .map(selector => `:is(${selector}):not(html):not(body){display:none!important;}`).join('\n');
        if (permanent.textContent !== css) permanent.textContent = css;
        if (!permanent.isConnected) root.append(permanent);
        appliedBody = document.body; appliedState = document.readyState; appliedCSS = css;
    }
    const stable = token => token.length < 70 && !/\d{4,}|[a-f\d]{10,}|^(css|jsx|sc)-/i.test(token);
    const anchorAttributes = ['data-ad-slot', 'data-slot', 'data-testid', 'data-test', 'itemprop'];
    function fragment(node) {
        if (node.id && stable(node.id)) return '#' + CSS.escape(node.id);
        let selector = node.localName;
        for (let i = 0, kept = 0; i < node.classList.length && i < 16 && kept < 2; i++) {
            const name = node.classList[i];
            if (stable(name)) { selector += '.' + CSS.escape(name); kept++; }
        }
        // Restrict stored attributes to short, structural tokens (never URLs or text).
        for (const name of anchorAttributes) {
            const value = node.getAttribute(name);
            if (value && stable(value) && /^[a-z][a-z0-9_-]*$/i.test(value)) {
                return selector + '[' + name + '="' + value + '"]';
            }
        }
        return selector;
    }
    function candidate(node) {
        // At most five structural probes and five positional fallbacks. Check the
        // stable parent path first: inserting a sibling must not retarget a rule.
        const parts = [], nodes = [];
        for (let cursor = node; cursor && cursor !== document.body && cursor !== root && nodes.length < 5; cursor = cursor.parentElement) {
            nodes.unshift(cursor);
            parts.unshift(fragment(cursor));
            const selector = parts.join(' > ');
            const check = inspect(selector);
            if (check.valid && check.count === 1) return { selector, positional: false, check };
        }
        for (let i = nodes.length - 1; i >= 0; i--) {
            const cursor = nodes[i], siblings = cursor.parentElement?.children;
            if (!siblings || siblings.length > 512) continue;
            let count = 0, index = 0;
            for (const sibling of siblings) {
                if (sibling.localName !== cursor.localName) continue;
                count++;
                if (sibling === cursor) index = count;
            }
            if (!index || count < 2) continue;
            parts[i] += ':nth-of-type(' + index + ')';
            const selector = parts.join(' > ');
            const check = inspect(selector);
            if (check.valid && check.count === 1) return { selector, positional: true, check };
        }
        return { selector: '', check: { valid: false, message: '无法单独定位此区域，请调整选择范围。' } };
    }

    function paint() {
        frame = 0;
        if (!outline) return;
        if (!target || !target.isConnected || preview) { outline.style.display = 'none'; return; }
        const rect = target.getBoundingClientRect();
        Object.assign(outline.style, { display: 'block', left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
    }
    function schedulePaint() { if (!frame) frame = requestAnimationFrame(paint); }
    function pick(node) {
        if (!node || own(node) || node === root || node === document.body) return;
        previewNodes = [];
        target = node;
        const result = candidate(node);
        draft = result.selector;
        const check = result.check;
        matches = check.valid ? check.count : 0;
        warning = !check.valid ? check.message : result.positional ? '此规则依赖页面位置，网站改版后可能需要重选。' : '';
        temporary.textContent = '';
        preview = false;
        paint();
    }
    function hit(x, y) {
        shield.style.pointerEvents = 'none';
        const node = document.elementFromPoint(x, y);
        shield.style.pointerEvents = 'auto';
        chain = [];
        for (let cursor = node; cursor && cursor !== root && cursor !== document.body && !own(cursor); cursor = cursor.parentElement) chain.push(cursor);
        depth = 0;
        if (!chain.length) {
            target = null; matches = 0; draft = ''; warning = ''; paint(); return;
        }
        pick(chain[0]);
    }
    function cancelClick(event) { event.preventDefault(); event.stopImmediatePropagation(); }
    function start() {
        stop(); active = true;
        shield = document.createElement('div'); outline = document.createElement('div');
        shield.setAttribute('aria-label', '选择要屏蔽的网页区域');
        shield.style.cssText = 'position:fixed!important;inset:0!important;z-index:2147483647!important;background:transparent!important;touch-action:pan-y pinch-zoom!important;';
        outline.style.cssText = 'display:none;position:fixed!important;pointer-events:none!important;z-index:2147483646!important;box-sizing:border-box!important;border:2px solid #1677ff!important;background:rgba(22,119,255,.16)!important;border-radius:4px!important;';
        // Keep the preview fixed while inspecting or scrolling the remaining content.
        // Pinches, scrolls that end near their starting point and secondary taps never retarget it.
        const moved = event => Math.hypot(event.clientX - down.x, event.clientY - down.y) >= 12;
        shield.addEventListener('pointerdown', event => {
            event.stopImmediatePropagation();
            down = !preview && event.isPrimary !== false && !(event.button > 0)
                ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
        });
        shield.addEventListener('pointermove', event => {
            if (down && (down.id !== event.pointerId || moved(event))) down = null;
        });
        shield.addEventListener('pointerup', event => {
            event.stopImmediatePropagation();
            if (!preview && down && down.id === event.pointerId && !moved(event)) hit(event.clientX, event.clientY);
            down = null;
        });
        shield.addEventListener('pointercancel', () => { down = null; });
        shield.addEventListener('click', cancelClick, true);
        shield.addEventListener('contextmenu', cancelClick, true);
        root.append(outline, shield);
        window.addEventListener('scroll', schedulePaint, true);
        window.addEventListener('resize', schedulePaint);
        window.visualViewport?.addEventListener('resize', schedulePaint);
        window.visualViewport?.addEventListener('scroll', schedulePaint);
        return state();
    }
    function stop() {
        previewNodes = [];
        down = null; active = false; preview = false; target = null; draft = ''; matches = 0; warning = ''; chain = []; depth = 0;
        temporary.textContent = ''; shield?.remove(); outline?.remove(); shield = outline = null;
        window.removeEventListener('scroll', schedulePaint, true); window.removeEventListener('resize', schedulePaint);
        window.visualViewport?.removeEventListener('resize', schedulePaint); window.visualViewport?.removeEventListener('scroll', schedulePaint);
        if (frame) cancelAnimationFrame(frame); frame = 0;
    }
    function destroy() {
        stop();
        permanent.remove();
        temporary.remove();
        try { delete window[key]; } catch (_) { window[key] = undefined; }
    }
    function state() {
        if (target && !target.isConnected) { chain = []; depth = 0; previewNodes = []; temporary.textContent = ''; target = null; draft = ''; matches = 0; preview = false; warning = '页面内容已变化，请重新选择。'; paint(); }
        return { active, selector: draft, count: matches, warning, preview, canShrink: depth > 0, canExpand: depth + 1 < chain.length };
    }
    function adjust(delta) {
        if (!active || preview || !chain.length) return state();
        depth = Math.max(0, Math.min(chain.length - 1, depth + delta)); pick(chain[depth]); return state();
    }
    function edit(selector) {
        temporary.textContent = ''; preview = false; previewNodes = []; target = null; chain = []; depth = 0;
        draft = selector; const check = inspect(selector); matches = check.count; warning = check.message; paint(); return state();
    }
    function confirmPreview(selector) {
        let current = [];
        const check = inspect(selector, nodes => { current = nodes; });
        if (active && preview && draft === selector && check.valid && current.length &&
            current.length === previewNodes.length && current.every((node, i) => node === previewNodes[i])) return check;
        const message = '网页内容已变化，请重新点选并预览。';
        if (selector === draft) {
            preview = false; previewNodes = []; temporary.textContent = ''; warning = message;
            matches = 0; target = null; draft = ''; chain = []; depth = 0; paint();
        }
        return { valid: false, count: 0, message };
    }
    function showPreview() {
        previewNodes = [];
        if (preview) { preview = false; temporary.textContent = ''; paint(); return state(); }
        const check = inspect(draft, nodes => { previewNodes = nodes; });
        if (!check.valid || !check.count || (target && !previewNodes.includes(target))) {
            warning = check.message || '页面内容已变化，请重新选择。'; matches = 0; return state();
        }
        matches = check.count;
        preview = true; temporary.textContent = `:is(${draft}):not(html):not(body){display:none!important;}`; paint(); return state();
    }
    window[key] = { attached, current, apply, start, stop, destroy, state, adjust, edit, inspect, confirmPreview, preview: showPreview };
    apply(selectors);
    return true;
})
