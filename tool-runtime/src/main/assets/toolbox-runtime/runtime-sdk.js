(() => {
  'use strict';
  const nativeBridge = globalThis.__TOOLBOX_BRIDGE_OBJECT__;
  const pending = new Map();
  const listeners = new Map();
  // Native unacknowledged events and this per-document backlog have separate budgets.
  const earlyEvents = new Map();
  const queuedNames = new Map();
  const lostEvents = new Map();
  const stateListeners = new Map();
  const flushHandlers = new Set();
  const writeMethods = new Set(['storage.apply', 'storage.set', 'storage.remove', 'storage.clear', 'storage.records.put', 'storage.records.patch', 'storage.records.delete', 'storage.records.clear', 'storage.secure.set', 'storage.secure.remove', 'background.stop']);
  let sequence = 0;
  let runtimeState = null;
  let readyPromise = null;
  let closeToken = null;
  let handledCloseToken = null;
  let flushFinishedToken = null;
  let disposed = false;
  let earlyBytes = 0;
  let replayIterator = null;
  let replayScheduled = false;
  let restartReplay = false;
  let receivedSequence = 0;
  let acknowledgedSequence = 0;
  let ackTimer = null;
  let ackBackoff = false;
  let ackInFlight = false;
  let ackFailed = false;
  const runtimeError = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
  const reportError = error => {
    try { globalThis.dispatchEvent(new CustomEvent('toolbox:runtime.error', { detail: error })); } catch (_) {}
  };
  const dispatchEventPayload = (name, payload) => {
    const callbacks = listeners.get(name);
    callbacks?.forEach(callback => { try { callback(payload); } catch (_) {} });
  };
  const scheduleReplay = () => {
    if (disposed || replayScheduled) return;
    replayScheduled = true;
    setTimeout(replayEvents, 0);
  };
  const replayEvents = () => {
    replayScheduled = false;
    if (disposed) return;
    if (!replayIterator || restartReplay) {
      replayIterator = earlyEvents.entries();
      restartReplay = false;
    }
    const started = performance.now();
    let inspected = 0;
    while (inspected < 32 && performance.now() - started < 2) {
      const next = replayIterator.next();
      if (next.done) { replayIterator = null; break; }
      inspected++;
      const [id, entry] = next.value;
      if (!listeners.get(entry.name)?.size) continue;
      earlyEvents.delete(id);
      earlyBytes -= entry.charge;
      const remaining = queuedNames.get(entry.name) - 1;
      remaining ? queuedNames.set(entry.name, remaining) : queuedNames.delete(entry.name);
      const payload = JSON.parse(entry.encoded).data;
      dispatchEventPayload(entry.name, payload);
    }
    if (replayIterator || restartReplay) scheduleReplay();
  };
  const retainEvent = (encoded, response) => {
    const charge = encoded.length * 2 + 128;
    if (earlyEvents.size >= 4096 || charge > 1024 * 1024 - earlyBytes) {
      const droppedCount = (lostEvents.get(response.event) || 0) + 1;
      lostEvents.set(response.event, droppedCount);
      reportError(runtimeError('EVENT_BACKLOG_OVERFLOW', 'Unsubscribed tool events exceeded the backlog budget', { event: response.event, droppedCount }));
      return;
    }
    earlyEvents.set(response.sequence, { name: response.event, encoded, charge });
    earlyBytes += charge;
    queuedNames.set(response.event, (queuedNames.get(response.event) || 0) + 1);
    if (listeners.get(response.event)?.size) scheduleReplay();
  };
  const acknowledgeEvents = () => {
    if (ackTimer !== null) { clearTimeout(ackTimer); ackTimer = null; }
    ackBackoff = false;
    if (disposed || ackFailed || ackInFlight || receivedSequence <= acknowledgedSequence) return;
    const upTo = receivedSequence;
    ackInFlight = true;
    call('runtime.ackEvents', { sequence: upTo }).then(() => {
      acknowledgedSequence = upTo;
    }).catch(error => {
      if (error.code === 'BUSY') {
        ackBackoff = true;
        ackTimer = setTimeout(acknowledgeEvents, 50);
      }
      else { ackFailed = true; reportError(error); }
    }).finally(() => {
      ackInFlight = false;
      arrangeAck();
    });
  };
  const arrangeAck = () => {
    if (disposed || ackFailed || ackInFlight || ackBackoff || receivedSequence <= acknowledgedSequence) return;
    if (receivedSequence - acknowledgedSequence >= 32) acknowledgeEvents();
    else if (ackTimer === null) ackTimer = setTimeout(acknowledgeEvents, 50);
  };
  const replayState = listener => {
    if (!runtimeState || !stateListeners.has(listener) || stateListeners.get(listener) >= runtimeState.revision) return;
    stateListeners.set(listener, runtimeState.revision);
    try { listener(runtimeState); } catch (_) {}
  };
  const validPerformanceTiers = { full: 'full', frosted: 'frosted', light: 'light', extreme: 'extreme' };
  const receiveState = state => {
    if (!state || state.generation !== __TOOLBOX_GENERATION__ || !Number.isSafeInteger(state.revision) ||
        state.revision < 0 || typeof state.foreground !== 'boolean' || typeof state.closing !== 'boolean' ||
        (runtimeState && state.revision <= runtimeState.revision)) return;
    const performanceTier = validPerformanceTiers[state.performanceTier] || (state.performanceMode ? 'light' : 'full');
    runtimeState = Object.freeze({
      generation: state.generation,
      revision: state.revision,
      foreground: state.foreground,
      closing: state.closing,
      performanceMode: Boolean(state.performanceMode || performanceTier === 'light' || performanceTier === 'extreme'),
      performanceTier,
    });
    closeToken = state.closing ? state.closeToken : null;
    stateListeners.forEach((_, listener) => replayState(listener));
    if (!state.foreground || state.closing) {
      for (const player of embeddedPlayers) player.close().catch(() => undefined);
    }
    if (!state.closing || typeof closeToken !== 'string' || closeToken === handledCloseToken) return;
    const ticket = closeToken;
    handledCloseToken = ticket;
    for (const streamId of streams.keys()) cancelStream(streamId).catch(() => undefined);
    for (const sessionId of mediaSessions.keys()) closeMedia(sessionId).catch(() => undefined);
    Promise.allSettled([...flushHandlers].map(handler => Promise.resolve().then(handler))).then(results => {
      const saved = results.every(result => result.status === 'fulfilled');
      if (disposed || closeToken !== ticket) return;
      flushFinishedToken = ticket;
      return call('runtime.flushComplete', { closeToken: ticket, saved });
    }).catch(error => { if (error.code !== 'CANCELLED' && error.code !== 'INVALID_SESSION') reportError(error); });
  };
  nativeBridge.onmessage = event => {
    let response;
    try { response = JSON.parse(event.data); } catch (_) { return; }
    if (response.type === 'runtimeState') { receiveState(response.data); return; }
    if (response.type === 'event' && typeof response.event === 'string') {
      if (response.generation !== __TOOLBOX_GENERATION__ || !Number.isSafeInteger(response.sequence) || response.sequence <= receivedSequence) return;
      receivedSequence = response.sequence;
      if (listeners.get(response.event)?.size && earlyEvents.size === 0) dispatchEventPayload(response.event, response.data);
      else retainEvent(event.data, response);
      try { globalThis.dispatchEvent(new CustomEvent(`toolbox:${response.event}`, { detail: response.data })); } catch (_) {}
      arrangeAck();
      return;
    }
    const waiter = pending.get(response.id);
    if (!waiter) return;
    pending.delete(response.id);
    response.ok ? waiter.resolve(response.result) : waiter.reject(Object.assign(new Error(response.error.message), response.error));
  };
  const invalidStorageMutation = () => Object.assign(new Error('Storage mutation must contain JSON values'), { code: 'INVALID_REQUEST' });
  const storageJson = (_, value) => {
    if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol' ||
        typeof value === 'bigint' || (typeof value === 'number' && !Number.isFinite(value))) throw invalidStorageMutation();
    return value;
  };
  const call = (method, params = {}) => {
    if (disposed) return Promise.reject(runtimeError('SESSION_ENDED', 'The tool document has ended'));
    const isWrite = writeMethods.has(method);
    const ticket = isWrite || method === 'runtime.flushComplete' ? closeToken : null;
    if (isWrite && ticket && flushFinishedToken === ticket) return Promise.reject(runtimeError('SESSION_ENDED', 'The final save has completed'));
    const id = `${Date.now().toString(36)}-${(++sequence).toString(36)}`;
    let encoded;
    try {
      encoded = JSON.stringify({ id, method, params, nonce: __TOOLBOX_NONCE__, toolId: __TOOLBOX_TOOL_ID__,
        versionCode: __TOOLBOX_VERSION_CODE__, generation: __TOOLBOX_GENERATION__
      }, method === 'storage.apply' ? storageJson : undefined);
    } catch (error) { return Promise.reject(error); }
    const attempt = () => new Promise((resolve, reject) => {
      if (disposed || (ticket && closeToken !== ticket)) { reject(runtimeError('CANCELLED', 'The close request was cancelled')); return; }
      pending.set(id, { resolve, reject });
      try { nativeBridge.postMessage(encoded); } catch (error) { pending.delete(id); reject(error); }
    }).catch(error => {
      // Retry final writes/acknowledgement while this close is current; keep native budgets unchanged.
      if (ticket && closeToken === ticket && error.code === 'BUSY') return new Promise(resolve => setTimeout(resolve, 50)).then(attempt);
      throw error;
    });
    return attempt();
  };
  const ensureReady = () => {
    if (!readyPromise) readyPromise = call('ready').then(result => {
      receiveState(result.runtimeState);
      return { ...result, runtimeState };
    }).catch(error => { readyPromise = null; throw error; });
    return readyPromise;
  };
  const subscribeState = listener => {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    stateListeners.set(listener, -1);
    queueMicrotask(() => replayState(listener));
    ensureReady().catch(reportError);
    return () => stateListeners.delete(listener);
  };
  // Bytes cross the bridge as one base64 string each way, never as a per-byte array.
  const toBase64 = value => {
    if (typeof value.toBase64 === 'function') return value.toBase64();
    let binary = '';
    for (let offset = 0; offset < value.length; offset += 0x8000) {
      binary += String.fromCharCode.apply(null, value.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  };
  const fromBase64 = text => {
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
    const binary = atob(text);
    const decoded = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) decoded[index] = binary.charCodeAt(index);
    return decoded;
  };
  const bytes = value => value instanceof Uint8Array ? { base64: toBase64(value) } : value;
  const shareImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
  let sharingImage = false;
  const shareImage = async (blob, { signal } = {}) => {
    if (!(blob instanceof Blob) || !blob.size) throw runtimeError('INVALID_REQUEST', 'An image Blob is required');
    if (!shareImageTypes.has(blob.type)) throw runtimeError('INVALID_MIME', 'The image format is unsupported');
    if (blob.size > 32 * 1024 * 1024) throw runtimeError('QUOTA_EXCEEDED', 'The image exceeds the share size limit');
    const check = () => {
      if (signal?.aborted) throw runtimeError('CANCELLED', 'Image sharing was cancelled');
    };
    check();
    if (sharingImage) throw runtimeError('BUSY', 'An image share is already in progress');
    const transferId = 'image-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const cancel = () => { call('share.image.cancel', { transferId }).catch(() => undefined); };
    const chunkSize = 256 * 1024;
    let launched = false;
    sharingImage = true;
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      await call('share.image.begin', { transferId, mimeType: blob.type, length: blob.size });
      for (let offset = 0; offset < blob.size; offset += chunkSize) {
        check();
        const chunk = new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer());
        check();
        await call('share.image.write', { transferId, offset, content: bytes(chunk) });
      }
      check();
      await call('share.image.finish', { transferId });
      launched = true;
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (!launched) cancel();
      sharingImage = false;
    }
  };
  const networkRequest = request => {
    if (request?.maxResponseBytes !== undefined &&
        (!Number.isSafeInteger(request.maxResponseBytes) || request.maxResponseBytes < 1)) {
      throw Object.assign(new TypeError('maxResponseBytes must be a positive safe integer'), { code: 'INVALID_REQUEST' });
    }
    return request && request.body instanceof Uint8Array
      ? { ...request, body: bytes(request.body), bodyEncoding: 'bytes' } : request;
  };
  const streams = new Map();
  const streamCancelled = () => Object.assign(new Error('Network stream cancelled'), { code: 'CANCELLED' });
  const forgetStream = streamId => {
    const state = streams.get(streamId);
    if (state) state.signal?.removeEventListener('abort', state.abort);
    streams.delete(streamId);
  };
  const cancelStream = streamId => {
    const state = streams.get(streamId);
    if (state) state.cancelled = true;
    forgetStream(streamId);
    return call('network.cancelStream', { streamId });
  };
  globalThis.addEventListener('pagehide', () => {
    for (const streamId of streams.keys()) cancelStream(streamId).catch(() => undefined);
  });
  const openStream = async (request, options = {}) => {
    const streamId = 'stream-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const state = { signal: options.signal, cancelled: false, abort: () => cancelStream(streamId).catch(() => undefined) };
    streams.set(streamId, state);
    state.signal?.addEventListener('abort', state.abort, { once: true });
    if (state.signal?.aborted) { forgetStream(streamId); throw streamCancelled(); }
    try {
      const opened = await call('network.openStream', { streamId, request: networkRequest(request) });
      if (state.cancelled) {
        cancelStream(streamId).catch(() => undefined);
        throw streamCancelled();
      }
      return opened;
    } catch (error) {
      forgetStream(streamId);
      if (state.cancelled) throw streamCancelled();
      throw error;
    }
  };
  const readStream = async (streamId, options = {}) => {
    const expectedChunkBytes = options.expectedChunkBytes;
    if (expectedChunkBytes !== undefined && (!Number.isSafeInteger(expectedChunkBytes) || expectedChunkBytes < 1)) {
      throw Object.assign(new TypeError('expectedChunkBytes must be a positive safe integer'), { code: 'INVALID_REQUEST' });
    }
    const state = streams.get(streamId);
    try {
      const chunk = await call('network.readStream', { streamId, ...(expectedChunkBytes === undefined ? {} : { expectedChunkBytes }) });
      if (state?.cancelled) throw streamCancelled();
      if (chunk.done) forgetStream(streamId);
      return { ...chunk, data: fromBase64(chunk.data) };
    } catch (error) {
      if (error.code !== 'BUSY') cancelStream(streamId).catch(() => undefined);
      throw error;
    }
  };
  const mediaSessions = new Map();
  const mediaCancelled = () => Object.assign(new Error('Network media cancelled'), { code: 'CANCELLED' });
  const forgetMedia = sessionId => {
    const state = mediaSessions.get(sessionId);
    if (state) state.signal?.removeEventListener('abort', state.abort);
    mediaSessions.delete(sessionId);
  };
  const closeMedia = sessionId => {
    const state = mediaSessions.get(sessionId);
    if (state) {
      state.cancelled = true;
      state.reject?.(mediaCancelled());
      state.reject = undefined;
    }
    forgetMedia(sessionId);
    return call('network.closeMedia', { sessionId }).then(() => undefined);
  };
  globalThis.addEventListener('pagehide', () => {
    for (const sessionId of mediaSessions.keys()) closeMedia(sessionId).catch(() => undefined);
  });
  const openMedia = async (request, options = {}) => {
    const signal = options.signal;
    if (signal?.aborted) throw mediaCancelled();
    const sessionId = 'media-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const params = { sessionId, url: request?.url, ...(request?.kind === undefined ? {} : { kind: request.kind }) };
    const state = { signal, cancelled: false, reject: undefined, abort: () => closeMedia(sessionId).catch(() => undefined) };
    return new Promise((resolve, reject) => {
      state.reject = reject;
      mediaSessions.set(sessionId, state);
      try {
        signal?.addEventListener('abort', state.abort, { once: true });
        if (signal?.aborted) {
          forgetMedia(sessionId);
          state.reject = undefined;
          reject(mediaCancelled());
          return;
        }
        call('network.openMedia', params).then(opened => {
          state.reject = undefined;
          if (state.cancelled) {
            closeMedia(sessionId).catch(() => undefined);
            return;
          }
          resolve(opened);
        }, error => {
          state.reject = undefined;
          forgetMedia(sessionId);
          reject(state.cancelled ? mediaCancelled() : error);
        });
      } catch (error) {
        state.reject = undefined;
        forgetMedia(sessionId);
        reject(error);
      }
    });
  };
  // The remote player lives in a separate native WebView, without this SDK or bridge.
  // Only its trusted local anchor is measured here. Keep at most one player per tool.
  const embeddedPlayers = new Set();
  let embeddedOpenQueue = Promise.resolve();
  let embeddedEventsSubscribed = false;
  const embeddedCancelled = () => runtimeError('CANCELLED', 'Embedded playback was closed');
  const embeddedBounds = element => {
    const doc = globalThis.document;
    if (!element || element.nodeType !== 1 || element.ownerDocument !== doc || !element.isConnected) {
      throw runtimeError('CANCELLED', 'The playback anchor is no longer in this document');
    }
    const view = doc.defaultView || globalThis;
    const rect = element.getBoundingClientRect();
    const viewport = view.visualViewport;
    const viewportWidth = viewport?.width || view.innerWidth || doc.documentElement.clientWidth;
    const viewportHeight = viewport?.height || view.innerHeight || doc.documentElement.clientHeight;
    const offsetX = viewport?.offsetLeft || 0, offsetY = viewport?.offsetTop || 0;
    if (![rect.left, rect.top, rect.width, rect.height, viewportWidth, viewportHeight].every(Number.isFinite) ||
        rect.width <= 0 || rect.height <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
      throw runtimeError('CANCELLED', 'The playback anchor has no visible layout');
    }
    let left = Math.max(rect.left, offsetX), top = Math.max(rect.top, offsetY);
    let right = Math.min(rect.left + rect.width, offsetX + viewportWidth);
    let bottom = Math.min(rect.top + rect.height, offsetY + viewportHeight);
    let hidden = Boolean(doc.hidden);
    for (let node = element; node; node = node.parentElement) {
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' ||
          style.contentVisibility === 'hidden' || style.opacity === '0') hidden = true;
      if (node === element) continue;
      const clipsX = /^(auto|scroll|hidden|clip)$/.test(style.overflowX || style.overflow);
      const clipsY = /^(auto|scroll|hidden|clip)$/.test(style.overflowY || style.overflow);
      if (clipsX || clipsY) {
        const box = node.getBoundingClientRect();
        const scaleX = node.offsetWidth > 0 ? box.width / node.offsetWidth : 1;
        const scaleY = node.offsetHeight > 0 ? box.height / node.offsetHeight : 1;
        const x = box.left + (node.clientLeft || 0) * scaleX;
        const y = box.top + (node.clientTop || 0) * scaleY;
        if (clipsX) {
          left = Math.max(left, x);
          right = Math.min(right, x + (node.clientWidth ?? box.width) * scaleX);
        }
        if (clipsY) {
          top = Math.max(top, y);
          bottom = Math.min(bottom, y + (node.clientHeight ?? box.height) * scaleY);
        }
      }
    }
    // A native child cannot be painted behind an HTML dialog. Hide it when the
    // local document puts another element over any part of the visible anchor.
    if (!hidden && right > left && bottom > top && typeof doc.elementFromPoint === 'function') {
      const inset = Math.min(2, (right - left) / 4, (bottom - top) / 4);
      const points = [[(left + right) / 2, (top + bottom) / 2],
        [left + inset, top + inset], [right - inset, top + inset],
        [left + inset, bottom - inset], [right - inset, bottom - inset]];
      hidden = points.some(([x, y]) => {
        const hit = doc.elementFromPoint(x - offsetX, y - offsetY);
        // Rounded clipping can expose an ancestor at the card's corners. That
        // background is not a dialog covering the player.
        return hit && hit !== element && !element.contains(hit) && !hit.contains?.(element);
      });
    }
    const clamp = (value, max) => Math.max(0, Math.min(max, value));
    const round = value => Math.round(value * 100) / 100;
    return Object.fromEntries(Object.entries({
      x: rect.left - offsetX, y: rect.top - offsetY,
      width: rect.width, height: rect.height, viewportWidth,
      clipTop: hidden ? rect.height : clamp(top - rect.top, rect.height),
      clipRight: clamp(rect.left + rect.width - right, rect.width),
      clipBottom: clamp(rect.top + rect.height - bottom, rect.height),
      clipLeft: clamp(left - rect.left, rect.width),
    }).map(([key, value]) => [key, round(value)]));
  };
  const openEmbedded = (url, element, options = {}) => {
    if (disposed) return Promise.reject(runtimeError('SESSION_ENDED', 'The tool document has ended'));
    if (options.signal?.aborted) return Promise.reject(embeddedCancelled());
    if (runtimeState && (!runtimeState.foreground || runtimeState.closing)) {
      return Promise.reject(runtimeError('SESSION_ENDED', 'Open the tool in the foreground before playing video'));
    }
    let initial;
    try { initial = embeddedBounds(element); } catch (error) { return Promise.reject(error); }
    for (const old of embeddedPlayers) old.close().catch(() => undefined);
    if (!embeddedEventsSubscribed) {
      embeddedEventsSubscribed = true;
      subscribe('browser.embeddedClosed', data => {
        if (typeof data?.id !== 'string') return;
        for (const player of embeddedPlayers) {
          if (player.id === data.id) player.close().catch(() => undefined);
          else if (!player.id) player.endedBeforeOpen.add(data.id);
        }
      });
    }
    return new Promise((resolve, reject) => {
      const doc = element.ownerDocument;
      const view = doc.defaultView || globalThis;
      let closedResolve, observer = null, frame = null, inFlight = false, nextBounds = null;
      let lastKey = JSON.stringify(initial), sampledAt = -Infinity, rejectOpen = reject;
      let closePromise = null;
      const closed = new Promise(done => { closedResolve = done; });
      const player = {
        id: null, cancelled: false, endedBeforeOpen: new Set(),
        close: () => {
          if (!player.cancelled) {
            player.cancelled = true;
            embeddedPlayers.delete(player);
            options.signal?.removeEventListener('abort', abort);
            doc.removeEventListener('visibilitychange', visibility);
            view.removeEventListener('scroll', schedule, true);
            view.removeEventListener('resize', schedule);
            view.visualViewport?.removeEventListener('scroll', schedule);
            view.visualViewport?.removeEventListener('resize', schedule);
            observer?.disconnect();
            if (frame !== null) view.cancelAnimationFrame(frame);
            frame = null;
            nextBounds = null;
            rejectOpen?.(embeddedCancelled());
            rejectOpen = null;
            closedResolve();
          }
          if (player.id && !closePromise) {
            closePromise = call('browser.closeEmbedded', { id: player.id }).then(() => undefined);
          }
          return closePromise || Promise.resolve();
        },
      };
      const abort = () => { player.close().catch(() => undefined); };
      const visibility = () => { if (doc.hidden) abort(); else schedule(); };
      const fail = error => {
        if (rejectOpen) { rejectOpen(error); rejectOpen = null; }
        player.close().catch(() => undefined);
      };
      const update = () => {
        if (player.cancelled || !player.id || inFlight || !nextBounds) return;
        const bounds = nextBounds;
        nextBounds = null;
        inFlight = true;
        call('browser.updateEmbedded', { id: player.id, ...bounds }).catch(fail).finally(() => {
          inFlight = false;
          if (nextBounds && !player.cancelled) update();
        });
      };
      const measure = timestamp => {
        frame = null;
        if (player.cancelled) return;
        if (!Number.isFinite(timestamp) || timestamp - sampledAt >= 32) {
          sampledAt = Number.isFinite(timestamp) ? timestamp : sampledAt;
          try {
            const bounds = embeddedBounds(element);
            const key = JSON.stringify(bounds);
            if (key !== lastKey) { lastKey = key; nextBounds = bounds; update(); }
          } catch (error) { fail(error); return; }
        }
        schedule();
      };
      function schedule() {
        if (!player.cancelled && frame === null) frame = view.requestAnimationFrame(measure);
      }
      embeddedPlayers.add(player);
      options.signal?.addEventListener('abort', abort, { once: true });
      doc.addEventListener('visibilitychange', visibility);
      view.addEventListener('scroll', schedule, { capture: true, passive: true });
      view.addEventListener('resize', schedule, { passive: true });
      view.visualViewport?.addEventListener('scroll', schedule, { passive: true });
      view.visualViewport?.addEventListener('resize', schedule, { passive: true });
      if (typeof view.ResizeObserver === 'function') {
        observer = new view.ResizeObserver(schedule);
        observer.observe(element);
      }
      if (options.signal?.aborted) abort();
      // A cancelled native open must settle and be closed before a later open can
      // replace it; otherwise an old authorization reply can displace a new video.
      embeddedOpenQueue = embeddedOpenQueue.catch(() => undefined).then(async () => {
        if (player.cancelled) return;
        try {
          initial = embeddedBounds(element);
          lastKey = JSON.stringify(initial);
          const opened = await call('browser.openEmbedded', { url, ...initial });
          if (!opened || typeof opened.id !== 'string' || !opened.id) {
            throw runtimeError('INVALID_RESPONSE', 'The host did not return a player session');
          }
          player.id = opened.id;
          if (player.cancelled || player.endedBeforeOpen.has(opened.id)) {
            await player.close();
            return;
          }
          rejectOpen = null;
          schedule();
          resolve(Object.freeze({ id: opened.id, close: player.close, closed }));
        } catch (error) { fail(error); }
      });
    });
  };
  globalThis.addEventListener('pagehide', () => {
    for (const player of embeddedPlayers) player.close().catch(() => undefined);
  });
  const subscribe = (name, listener) => {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    if (lostEvents.has(name)) throw runtimeError('EVENT_BACKLOG_OVERFLOW', 'Some early events were lost', { event: name, droppedCount: lostEvents.get(name) });
    let callbacks = listeners.get(name);
    if (!callbacks) listeners.set(name, callbacks = new Set());
    callbacks.add(listener);
    if (queuedNames.has(name)) { restartReplay = true; scheduleReplay(); }
    ensureReady().catch(reportError);
    return () => { callbacks.delete(listener); if (!callbacks.size) listeners.delete(name); };
  };
  const api = {
    ready: ensureReady,
    runtime: {
      supportsFullscreen: '__TOOLBOX_ALLOW_FULLSCREEN__' === 'true',
      getState: () => call('runtime.getState').then(state => { receiveState(state); return runtimeState; }),
      onStateChanged: subscribeState,
      registerFlushHandler: handler => {
        if (typeof handler !== 'function') throw new TypeError('handler must be a function');
        flushHandlers.add(handler);
        ensureReady().catch(reportError);
        return () => flushHandlers.delete(handler);
      }
    },
    ui: { toast: message => call('ui.toast', { message }) },
    crypto: { sha256: value => call('crypto.sha256', { value: bytes(value) }) },
    storage: {
      get: key => call('storage.get', { key }),
      getMany: keys => call('storage.getMany', { keys }),
      apply: mutation => mutation && typeof mutation === 'object' && !Array.isArray(mutation)
        ? call('storage.apply', mutation) : Promise.reject(invalidStorageMutation()),
      set: (key, value) => call('storage.set', { key, value }),
      remove: key => call('storage.remove', { key }),
      keys: () => call('storage.keys'),
      clear: () => call('storage.clear'),
      records: {
        get: request => call('storage.records.get', request),
        put: request => call('storage.records.put', request),
        patch: request => call('storage.records.patch', request),
        delete: request => call('storage.records.delete', request),
        query: request => call('storage.records.query', request),
        counts: request => call('storage.records.counts', request),
        clear: collection => call('storage.records.clear', collection === undefined ? {} : { collection })
      },
      secure: {
        get: key => call('storage.secure.get', { key }),
        set: (key, value) => call('storage.secure.set', { key, value }),
        remove: key => call('storage.secure.remove', { key })
      }
    },
    device: { getBasicInfo: () => call('device.getBasicInfo') },
    haptics: { perform: effect => call('haptics.perform', { effect }) },
    clipboard: {
      writeText: text => call('clipboard.writeText', { text }),
      readText: () => call('clipboard.readText')
    },
    network: { request: request => call('network.request', networkRequest(request)), openStream, readStream, cancelStream, openMedia, closeMedia },
    notifications: {
      post: (id, title, body) => call('notifications.post', { id, title, body }),
      update: (id, title, body) => call('notifications.update', { id, title, body }),
      cancel: id => call('notifications.cancel', { id }),
      onOpen: listener => subscribe('notifications.open', listener),
      live: {
        start: request => call('notifications.live.start', request),
        update: request => call('notifications.live.update', request),
        end: sessionId => call('notifications.live.end', { sessionId })
      }
    },
    background: {
      enqueue: spec => call('background.enqueue', spec),
      schedulePeriodic: spec => call('background.schedulePeriodic', spec),
      start: options => call('background.start', options === undefined ? {} : options),
      stop: sessionId => call('background.stop', { sessionId }),
      status: sessionId => call('background.status', { sessionId }),
      updateActivity: request => call('background.updateActivity', request),
      list: () => call('background.list'),
      listSessions: () => call('background.listSessions'),
      getResult: taskId => call('background.getResult', { taskId }),
      cancel: taskId => call('background.cancel', { taskId }),
      setTimer: (key, intervalMs) => call('background.setTimer', { key, intervalMs }),
      cancelTimer: key => call('background.cancelTimer', { key }),
      onRestore: listener => subscribe('background.restore', listener),
      onTimer: listener => subscribe('background.timer', listener)
    },
    share: { text: text => call('share.text', { text }), image: shareImage },
    browser: { open: url => call('browser.open', { url }).then(() => undefined), openEmbedded },
    files: {
      open: mimeTypes => call('files.open', mimeTypes === undefined ? {} : { mimeTypes }),
      openMultiple: maxItems => call('files.openMultiple', maxItems === undefined ? {} : { maxItems }),
      save: (suggestedName, mimeType, content) => call('files.save', { suggestedName, mimeType, content: bytes(content) }),
      read: token => call('files.read', { token }).then(result => fromBase64(result.base64))
    },
    shortcuts: { pin: name => call('shortcuts.pin', name === undefined ? {} : { name }) },
    camera: { capture: () => call('camera.capture') },
    location: {
      getCurrent: (accuracy, timeoutMs) => call('location.getCurrent', {
        ...(accuracy === undefined ? {} : { accuracy }),
        ...(timeoutMs === undefined ? {} : { timeoutMs })
      }),
      watch: options => call('location.watch', options === undefined ? {} : options),
      clearWatch: watchId => call('location.clearWatch', { watchId }),
      onChanged: listener => subscribe('location.onChanged', listener)
    },
    alarms: {
      schedule: options => call('alarms.schedule', options),
      list: () => call('alarms.list'),
      cancel: id => call('alarms.cancel', { id }),
      onAlarm: listener => subscribe('alarm', listener)
    }
  };
  Object.defineProperty(globalThis, 'ToolBox', { value: Object.freeze(api), configurable: false, writable: false });
  globalThis.addEventListener('pagehide', () => {
    disposed = true;
    if (ackTimer !== null) clearTimeout(ackTimer);
    earlyEvents.clear(); queuedNames.clear(); lostEvents.clear();
    listeners.clear(); stateListeners.clear(); flushHandlers.clear();
    earlyBytes = 0;
    pending.forEach(waiter => waiter.reject(runtimeError('SESSION_ENDED', 'The tool document has ended')));
    pending.clear();
  });
  queueMicrotask(() => ensureReady().catch(reportError));
})();
