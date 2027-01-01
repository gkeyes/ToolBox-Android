import assert from "node:assert/strict";
import test from "node:test";
const SKIP_LEGACY = "legacy src/hooks/swipeGesture.js retired; useSwipeBack/ReaderView gestures now covered by browser gesture checks";

const point = (clientX, clientY, identifier = 0) => ({ clientX, clientY, identifier });

function harness() {
  const document = new EventTarget();
  document.defaultView = new EventTarget();
  document.visibilityState = "visible";
  const gestureRef = { current: null };
  let selected = false;
  let blocked = false;
  let calls = 0;
  let timeStamp = 0;
  let options = { onSwipeRight: () => { calls += 1; } };
  document.getSelection = () => ({ rangeCount: selected ? 1 : 0, isCollapsed: !selected });
  const detach = attachSwipeGesture(document, {
    gestureRef,
    getOptions: () => options,
    isBlocked: () => blocked,
  });
  const dispatch = (type, touches, changedTouches = [], extra = {}) => {
    const event = new Event(type, { cancelable: extra.cancelable ?? true });
    Object.assign(event, { touches, changedTouches });
    Object.defineProperty(event, "timeStamp", { value: extra.timeStamp ?? (timeStamp += 16) });
    if (extra.target) Object.defineProperty(event, "target", { value: extra.target });
    if (extra.prevented) event.preventDefault();
    document.dispatchEvent(event);
    return event;
  };
  return {
    document, gestureRef, detach, dispatch,
    start: (x = 0, y = 0, extra) => dispatch("touchstart", [point(x, y)], [], extra),
    move: (x, y, extra) => dispatch("touchmove", [point(x, y)], [], extra),
    end: (x, y, extra) => dispatch("touchend", [], [point(x, y)], extra),
    select: (value) => { selected = value; },
    block: (value) => { blocked = value; },
    setOptions: (value) => { options = value; },
    calls: () => calls,
  };
}

test("8 px direction lock accepts a clearly horizontal 1.25-to-1 movement", { skip: SKIP_LEGACY }, () => {
  assert.equal(resolveSwipeDirection(7, -7), null);
  assert.equal(resolveSwipeDirection(8, 0), "horizontal");
  assert.equal(resolveSwipeDirection(8, 8), "vertical");
  assert.equal(resolveSwipeDirection(10, 8), "vertical");
  assert.equal(resolveSwipeDirection(11, 8), "horizontal");
  assert.equal(resolveSwipeDirection(15, 10), "horizontal");
});

test("zero coordinates work and the direction-lock event itself stops scrolling", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  h.start(0, 0);
  assert.equal(h.move(3, 2).defaultPrevented, false);
  assert.equal(h.move(8, 1).defaultPrevented, true);
  assert.equal(h.move(65, 3).defaultPrevented, true);
  h.end(65, 3);
  h.end(65, 3);
  assert.equal(h.calls(), 1);
  assert.equal(h.gestureRef.current, null);
  h.detach();
});

test("once vertical, even a large later right drift cannot become back", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  h.start(20, 20);
  assert.equal(h.move(21, 28).defaultPrevented, false);
  assert.equal(h.move(150, 30).defaultPrevented, false);
  h.end(150, 30);
  assert.equal(h.calls(), 0);
  h.detach();
});

test("horizontal lock survives later vertical drift without a second direction decision", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  h.start();
  h.move(9, 0);
  assert.equal(h.move(70, 90).defaultPrevented, true);
  h.end(70, 90);
  assert.equal(h.calls(), 1);
  h.detach();
});

test("taps, release-only movement, left swipes and a drag ending at threshold do not go back", { skip: SKIP_LEGACY }, () => {
  for (const scenario of [[], [[60, 0, "end"]], [[-70, 0]], [[50, 0]], [[70, 0], [40, 0]]]) {
    const h = harness();
    h.start();
    for (const [x, y, kind] of scenario) {
      if (kind === "end") h.end(x, y);
      else h.move(x, y);
    }
    const [x = 0, y = 0] = scenario.at(-1) ?? [];
    h.end(x, y);
    assert.equal(h.calls(), 0);
    h.detach();
  }
});

test("touchcancel drops an active swipe and the next gesture starts cleanly", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  h.start();
  h.move(80, 0);
  h.dispatch("touchcancel", [], [point(80, 0)]);
  h.end(80, 0);
  assert.equal(h.calls(), 0);
  h.start();
  h.move(80, 0);
  h.end(80, 0);
  assert.equal(h.calls(), 1);
  h.detach();
});

test("touchcancel with remaining touches cannot block the next single-finger swipe", { skip: SKIP_LEGACY }, () => {
  for (const touches of [[point(80, 0)], [point(80, 0), point(100, 20, 1)]]) {
    const h = harness();
    h.start();
    h.move(80, 0);
    h.dispatch("touchcancel", touches, [point(80, 0)]);
    assert.equal(h.gestureRef.current, null);
    assert.equal(h.move(100, 0).defaultPrevented, false);
    assert.equal(h.calls(), 0);
    // A canceled stream need not deliver touchend before the next touchstart.
    h.start();
    assert.equal(h.move(80, 0).defaultPrevented, true);
    h.end(80, 0);
    assert.equal(h.calls(), 1);
    h.detach();
  }
});

test("a fresh single-finger start recovers after a multi-touch stream loses its end", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  h.start();
  h.move(60, 0);
  h.dispatch("touchstart", [point(60, 0), point(80, 20, 1)]);
  assert.equal(h.move(100, 0).defaultPrevented, false);
  assert.equal(h.calls(), 0);
  // Only one active contact at a new start proves the old contacts have left.
  h.dispatch("touchstart", [point(20, 0, 2)]);
  assert.equal(h.dispatch("touchmove", [point(100, 0, 2)]).defaultPrevented, true);
  h.dispatch("touchend", [], [point(100, 0, 2)]);
  assert.equal(h.calls(), 1);
  h.detach();
});

test("stale contacts absent from changedTouches do not block new swipes or their release", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  const stale = [point(0, 200, 1), point(200, 220, 2)];
  for (let index = 0; index < 2; index += 1) {
    h.dispatch("touchstart", [...stale, point(20, 0)], [point(20, 0)]);
    const move = h.dispatch("touchmove", [...stale, point(100, 0)], [point(100, 0)]);
    assert.equal(move.defaultPrevented, true);
    h.dispatch("touchend", stale, [point(100, 0)]);
    assert.equal(h.calls(), index + 1);
    assert.equal(h.gestureRef.current, null);
  }
  h.detach();
});

test("a real second contact still cancels a swipe among stale WebView contacts", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  const stale = [point(0, 200, 1), point(200, 220, 2)];
  h.dispatch("touchstart", [...stale, point(20, 0)], [point(20, 0)]);
  assert.equal(h.dispatch("touchmove", [...stale, point(100, 0)], [point(100, 0)]).defaultPrevented, true);
  h.dispatch("touchstart", [...stale, point(100, 0), point(120, 20, 3)], [point(120, 20, 3)]);
  assert.equal(h.gestureRef.current, null);
  h.dispatch("touchend", [...stale, point(100, 0)], [point(120, 20, 3)]);
  assert.equal(h.dispatch("touchmove", [...stale, point(150, 0)], [point(150, 0)]).defaultPrevented, false);
  h.dispatch("touchend", stale, [point(150, 0)]);
  assert.equal(h.calls(), 0);
  h.dispatch("touchstart", [...stale, point(20, 0)], [point(20, 0)]);
  h.dispatch("touchmove", [...stale, point(100, 0)], [point(100, 0)]);
  h.dispatch("touchend", stale, [point(100, 0)]);
  assert.equal(h.calls(), 1);
  h.detach();
});

test("blur and hiding cancel an owned swipe once and discard contacts from the old stream", { skip: SKIP_LEGACY }, () => {
  for (const type of ["blur", "visibilitychange"]) {
    const h = harness();
    const cancellations = [];
    let backs = 0;
    h.setOptions({ onSwipeRight: () => { backs += 1; }, onCancel: ({ reason }) => cancellations.push(reason) });
    h.start();
    h.move(80, 0);
    if (type === "blur") h.document.defaultView.dispatchEvent(new Event(type));
    else {
      h.document.visibilityState = "hidden";
      h.document.dispatchEvent(new Event(type));
      h.document.visibilityState = "visible";
    }
    assert.equal(h.gestureRef.current, null);
    assert.deepEqual(cancellations, [type]);
    // The old contact remains in WebView's list, but a different new one works.
    const stale = point(80, 0);
    h.dispatch("touchstart", [stale, point(20, 20, 1)], [point(20, 20, 1)]);
    assert.equal(h.dispatch("touchmove", [stale, point(100, 20, 1)], [point(100, 20, 1)]).defaultPrevented, true);
    h.dispatch("touchend", [stale], [point(100, 20, 1)]);
    assert.equal(backs, 1);
    assert.deepEqual(cancellations, [type]);
    h.detach();
  }
});

test("a second finger cancels until all fingers lift, even when the first finger remains", { skip: SKIP_LEGACY }, () => {
  for (const type of ["touchstart", "touchmove"]) {
    const h = harness();
    h.start();
    h.move(60, 0);
    h.dispatch(type, [point(60, 0), point(80, 20, 1)]);
    h.dispatch("touchend", [point(60, 0)], [point(80, 20, 1)]);
    assert.equal(h.move(100, 0).defaultPrevented, false);
    h.end(100, 0);
    assert.equal(h.calls(), 0);
    h.detach();
  }
});

test("touch identity changes and a different finger's release cannot complete a swipe", { skip: SKIP_LEGACY }, () => {
  for (const type of ["touchmove", "touchend"]) {
    const h = harness();
    h.start();
    h.move(60, 0);
    h.dispatch(type, type === "touchmove" ? [point(100, 0, 1)] : [], [point(100, 0, 1)]);
    h.end(100, 0);
    assert.equal(h.calls(), 0);
    h.detach();
  }
});

test("an excluded start clears any old active gesture", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  h.start();
  h.move(70, 0);
  const target = { parentElement: { matches: () => true } };
  h.start(10, 0, { target });
  assert.equal(h.move(90, 0).defaultPrevented, false);
  h.end(90, 0);
  assert.equal(h.calls(), 0);
  h.detach();
});

test("nested horizontal scrollers are excluded; clipped or vertical content is not", { skip: SKIP_LEGACY }, () => {
  const scroller = {
    scrollWidth: 600, clientWidth: 300,
    ownerDocument: { defaultView: { getComputedStyle: () => ({ overflowX: "auto" }) } },
  };
  assert.equal(shouldExcludeSwipeTarget({ nodeType: 3, parentElement: scroller }), true);
  scroller.ownerDocument.defaultView.getComputedStyle = () => ({ overflowX: "hidden" });
  assert.equal(shouldExcludeSwipeTarget({ parentElement: scroller }), false);
  scroller.scrollWidth = 300;
  assert.equal(shouldExcludeSwipeTarget({ parentElement: scroller }), false);
});

test("selection and modal/gallery blockers cancel at start, move and release", { skip: SKIP_LEGACY }, () => {
  for (const blocker of ["select", "block"]) {
    for (const phase of ["start", "move", "end"]) {
      const h = harness();
      if (phase === "start") h[blocker](true);
      h.start();
      if (phase === "move") h[blocker](true);
      const move = h.move(80, 0);
      if (phase !== "end") assert.equal(move.defaultPrevented, false);
      if (phase === "end") h[blocker](true);
      h.end(80, 0);
      assert.equal(h.calls(), 0);
      h[blocker](false);
      h.end(90, 0);
      assert.equal(h.calls(), 0);
      h.detach();
    }
  }
});

test("browser-owned scroll and events already handled by a control cancel navigation", { skip: SKIP_LEGACY }, () => {
  for (const extra of [{ cancelable: false }, { prevented: true }]) {
    const h = harness();
    h.start();
    h.move(80, 0, extra);
    h.end(80, 0);
    assert.equal(h.calls(), 0);
    h.detach();
  }
});

test("a touch that stops a fling still swipes although its moves are uncancelable", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  h.dispatch("scroll", [], [], { timeStamp: 1000 });
  h.start(0, 0, { timeStamp: 1050 });
  h.move(40, 2, { cancelable: false, timeStamp: 1066 });
  h.move(80, 3, { cancelable: false, timeStamp: 1082 });
  h.end(80, 3, { timeStamp: 1098 });
  assert.equal(h.calls(), 1);
  // Long after the last scroll, an uncancelable move still means the browser owns it.
  h.start(0, 0, { timeStamp: 2000 });
  h.move(80, 0, { cancelable: false, timeStamp: 2016 });
  h.end(80, 0, { timeStamp: 2032 });
  assert.equal(h.calls(), 1);
  h.detach();
});

test("current callback and threshold apply without listener rebinding; teardown removes handlers", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  let currentCalls = 0;
  h.start();
  h.move(60, 0);
  h.setOptions({ threshold: 75, onSwipeRight: () => { currentCalls += 1; } });
  h.end(60, 0);
  h.start();
  h.move(80, 0);
  h.end(80, 0);
  assert.equal(h.calls(), 0);
  assert.equal(currentCalls, 1);
  h.detach();
  h.start();
  assert.equal(h.move(90, 0).defaultPrevented, false);
  h.end(90, 0);
  assert.equal(currentCalls, 1);
  assert.equal(h.gestureRef.current, null);
});

test("custom thresholds still support a deliberate right swipe", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  let calls = 0;
  h.setOptions({ threshold: 36, onSwipeRight: () => { calls += 1; } });
  h.start(10, 20);
  assert.equal(h.move(18, 21).defaultPrevented, true);
  h.end(48, 22);
  assert.equal(calls, 1);
  h.detach();
});

test("follow callbacks start on horizontal lock, update in pixels, and end once", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  const starts = [];
  const moves = [];
  const ends = [];
  h.setOptions({ onStart: (value) => starts.push(value), onMove: (value) => moves.push(value), onEnd: (value) => ends.push(value) });
  h.start(10, 20, { timeStamp: 0 });
  h.move(15, 22, { timeStamp: 10 });
  assert.equal(starts.length, 0);
  h.move(20, 22, { timeStamp: 20 });
  h.move(50, 24, { timeStamp: 40 });
  h.end(60, 24, { timeStamp: 50 });
  h.end(70, 24, { timeStamp: 60 });
  assert.equal(starts.length, 1);
  assert.equal(moves.length, 2);
  assert.equal(ends.length, 1);
  assert.equal(moves[1].deltaX, 40);
  assert.equal(moves[1].deltaY, 4);
  assert.equal(ends[0].deltaX, 50);
  assert.equal(ends[0].velocityX, 1000);
  assert.equal(ends[0].timeStamp, 50);
  h.detach();
});

test("recent velocity reflects a reversal and expires after a release pause", { skip: SKIP_LEGACY }, () => {
  for (const pause of [false, true]) {
    const h = harness();
    let release;
    h.setOptions({ onEnd: (value) => { release = value; } });
    h.start(0, 0, { timeStamp: 0 });
    h.move(100, 0, { timeStamp: 20 });
    if (!pause) h.move(70, 0, { timeStamp: 40 });
    h.end(pause ? 100 : 70, 0, { timeStamp: pause ? 200 : 50 });
    assert.equal(release.velocityX, pause ? 0 : -1000);
    h.detach();
  }
});

test("enabled can be a current predicate; disabling an owned swipe emits one cancellation", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  let enabled = false;
  const cancellations = [];
  h.setOptions({ enabled: () => enabled, onCancel: (value) => cancellations.push(value) });
  h.start();
  assert.equal(h.move(70, 0).defaultPrevented, false);
  h.end(70, 0);
  enabled = true;
  h.start();
  assert.equal(h.move(70, 0).defaultPrevented, true);
  enabled = false;
  h.move(80, 0);
  h.end(80, 0);
  assert.equal(cancellations.length, 1);
  assert.equal(cancellations[0].reason, "blocked");
  h.detach();
});

test("start veto preserves native left gestures and cancel callbacks never become end callbacks", { skip: SKIP_LEGACY }, () => {
  const h = harness();
  const cancellations = [];
  let ends = 0;
  h.setOptions({ onStart: ({ deltaX }) => deltaX > 0, onCancel: (value) => cancellations.push(value), onEnd: () => { ends += 1; } });
  h.start();
  assert.equal(h.move(-80, 0).defaultPrevented, false);
  h.end(-80, 0);
  assert.equal(cancellations.length, 0);
  h.start();
  h.move(80, 0);
  h.dispatch("touchcancel", [], [point(80, 0)]);
  h.end(80, 0);
  assert.equal(cancellations.length, 1);
  assert.equal(cancellations[0].reason, "touchcancel");
  assert.equal(ends, 0);
  h.detach();
});
