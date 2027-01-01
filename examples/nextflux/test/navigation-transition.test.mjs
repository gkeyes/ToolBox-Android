import assert from "node:assert/strict";
import test from "node:test";
const SKIP_LEGACY = "legacy src/motion/navigationTransition.mjs retired in v2.css motion system";

test("navigation visual state keeps iOS-style parallax restrained and compositor-only", { skip: SKIP_LEGACY }, () => {
  const resting = navigationVisualState(0, 400);
  assert.equal(resting.progress, 0);
  assert.equal(resting.listX, -92);
  assert.equal(resting.coverOpacity, 0.025);
  assert.equal(resting.shadowOpacity, 0);

  const half = navigationVisualState(200, 400);
  assert.equal(half.progress, 0.5);
  assert.ok(half.listX > -12 && half.listX < -11);
  assert.ok(half.coverOpacity > 0.003 && half.coverOpacity < 0.0032);
  assert.equal(half.shadowOpacity, 0.32);

  const revealed = navigationVisualState(400, 400);
  assert.equal(revealed.progress, 1);
  assert.equal(revealed.listX, 0);
  assert.equal(revealed.coverOpacity, 0);
  assert.equal(revealed.shadowOpacity, 0);
});

test("navigation state machine models push, interactive pop and exit explicitly", { skip: SKIP_LEGACY }, () => {
  const changes = [];
  const machine = createNavigationTransitionMachine({ onChange: (next, previous) => changes.push([previous, next]) });
  assert.equal(machine.state, NAVIGATION_STATES.IDLE);
  assert.equal(machine.transition(NAVIGATION_STATES.PREPARING), true);
  assert.equal(machine.transition(NAVIGATION_STATES.ENTERING), true);
  assert.equal(machine.transition(NAVIGATION_STATES.INTERACTIVE_POP), true);
  assert.equal(machine.transition(NAVIGATION_STATES.SETTLING_POP), true);
  assert.equal(machine.transition(NAVIGATION_STATES.EXITING), true);
  assert.equal(machine.transition(NAVIGATION_STATES.PREPARING), false);
  machine.reset(NAVIGATION_STATES.IDLE);
  assert.equal(machine.state, NAVIGATION_STATES.IDLE);
  assert.deepEqual(changes.slice(0, 5), [
    ["idle", "preparing"],
    ["preparing", "entering"],
    ["entering", "interactive-pop"],
    ["interactive-pop", "settling-pop"],
    ["settling-pop", "exiting"],
  ]);
});

test("composited push and interactive back agree at each sampled offset, including partial pushes", { skip: SKIP_LEGACY }, () => {
  const layers = {};
  const layer = (key) => ({
    animate(frames) {
      layers[key] = frames;
      return { finished: new Promise(() => {}), cancel() {} };
    },
    querySelector: layer,
  });
  const page = { ...layer("page"), parentElement: layer("root") };
  const cancel = animateNavigationPush(page, { from: 240, width: 400 });
  const frames = layers[".nextflux-article-list-page"];
  assert.ok(frames.length > 2);
  frames.forEach((frame, i) => {
    const state = navigationVisualState(240 * (1 - i / (frames.length - 1)), 400);
    assert.equal(frame.transform, "translate3d(" + state.listX + "px,0,0)");
    assert.equal(layers[".nextflux-list-transition-cover"][i].opacity, state.coverOpacity);
    assert.equal(layers[".nextflux-transition-shadow"][i].opacity, state.shadowOpacity);
  });
  cancel();
});
