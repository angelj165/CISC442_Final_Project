'use strict';

const assert = require('assert');
const PalmCV = require('./palmcv.js');

// Deterministic PRNG for reproducible benchmark tables
function makeRng(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('=== 1. UNIT TESTS: GEOMETRY, INVARIANCE & EXPRESSION ===');

test('Similarity transform H = S*R*T invariant to translation, rotation, and scale', () => {
  const rotations = [-120, -45, 0, 35, 90, 175];
  const scales = [70, 140, 260];
  const positions = [[0.25, 0.35], [0.55, 0.65], [0.80, 0.80]];
  for (const pat of PalmCV.PATTERNS) {
    for (const rot of rotations) {
      for (const sc of scales) {
        for (const [tx, ty] of positions) {
          const hand = PalmCV.generateSyntheticHand(pat, { tx, ty, scalePx: sc, rollDeg: rot });
          const res = PalmCV.geometry(hand, 1280, 720);
          assert.strictEqual(res.key, pat, `Failed on ${pat} rot=${rot} scale=${sc}`);
        }
      }
    }
  }
});

test('Aspect-ratio correction handles 16:9, 4:3, and vertical 9:16 frames equally', () => {
  for (const [w, h] of [[1920, 1080], [640, 480], [720, 1280]]) {
    const hand = PalmCV.generateSyntheticHand('1001', { width: w, height: h, rollDeg: 40, scalePx: 130 });
    assert.strictEqual(PalmCV.geometry(hand, w, h).key, '1001');
  }
});

test('Degenerate & malformed inputs safely rejected', () => {
  assert.strictEqual(PalmCV.normalize(null, 1280, 720), null);
  assert.strictEqual(PalmCV.normalize([], 1280, 720), null);
  const flat = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  assert.strictEqual(PalmCV.normalize(flat, 1280, 720), null);
});

test('Temporal Gate rejects transient flicker (<180ms) and triggers after hold', () => {
  const gate = new PalmCV.Gate(180, 220);
  assert.strictEqual(gate.update('1000', 0).trigger, null);
  assert.strictEqual(gate.update('1000', 100).trigger, null);
  // Flicker switches to 1100 before 180ms
  assert.strictEqual(gate.update('1100', 150).trigger, null);
  assert.strictEqual(gate.update('1100', 335).trigger, '1100');
  // Brief dropout (<220ms) should not stop note
  assert.strictEqual(gate.update(null, 400).stop, false);
  assert.strictEqual(gate.update(null, 550).stop, false);
  // Sustained dropout (>=220ms) stops note
  assert.strictEqual(gate.update(null, 630).stop, true);
});

test('Expression Hand: Scale-invariant pinch aperture yields identical filter cutoff at near & far distances', () => {
  const near = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { scalePx: 250, pinchRatio: 0.55 }), 1280, 720);
  const far = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { scalePx: 90, pinchRatio: 0.55 }), 1280, 720);
  assert(Math.abs(near.filterHz - far.filterHz) < 1e-6);
});

test('Expression Hand: Wrist roll deadzone (±8°) and pitch bend range (±200 cents)', () => {
  const center = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { rollDeg: 5 }), 1280, 720);
  const posMax = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { rollDeg: 45 }), 1280, 720);
  const negMax = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { rollDeg: -45 }), 1280, 720);
  assert.strictEqual(center.pitchCents, 0);
  assert(Math.abs(posMax.pitchCents - 200) < 1e-3);
  assert(Math.abs(negMax.pitchCents + 200) < 1e-3);
});

test('Expression Hand: Screen-side two-hand role assignment & swapHands toggle', () => {
  const leftScreen = PalmCV.generateSyntheticHand('1000', { tx: 0.75 });  // raw x=0.75 -> left in mirrored view
  const rightScreen = PalmCV.generateSyntheticHand('1111', { tx: 0.25 }); // raw x=0.25 -> right in mirrored view
  const normal = PalmCV.assignHands([rightScreen, leftScreen], false);
  assert.strictEqual(normal.chordHand, leftScreen);
  assert.strictEqual(normal.exprHand, rightScreen);
  const swapped = PalmCV.assignHands([rightScreen, leftScreen], true);
  assert.strictEqual(swapped.chordHand, rightScreen);
  assert.strictEqual(swapped.exprHand, leftScreen);
});

console.log(`\nUnit tests passed: ${passed}/7\n`);

console.log('=== 2. MONTE CARLO NOISE ROBUSTNESS BENCHMARK (1,800 TRIALS) ===');
// Evaluates single-frame accuracy vs. 4-frame temporal FeatureMean across realistic MediaPipe jitter levels
const noiseLevels = [0.003, 0.006, 0.009, 0.012];
for (const sigma of noiseLevels) {
  const rng = makeRng(1000 + Math.round(sigma * 10000));
  let rawOk = 0, smoothOk = 0, rawUnmapped = 0, smoothUnmapped = 0;
  const total = PalmCV.PATTERNS.length * 200;

  for (const pat of PalmCV.PATTERNS) {
    for (let trial = 0; trial < 200; trial++) {
      const fm = new PalmCV.FeatureMean(100);
      const rot = (rng() - 0.5) * 110;
      const sc = 90 + rng() * 140;
      let rawKey = null, smoothKey = null;

      for (let frame = 0; frame < 4; frame++) {
        const hand = PalmCV.generateSyntheticHand(pat, {
          rollDeg: rot,
          scalePx: sc,
          noiseStdNorm: sigma,
          rng
        });
        const g = PalmCV.geometry(hand, 1280, 720);
        rawKey = g.key;
        smoothKey = PalmCV.classifyFeatures(fm.update(g.features, frame * 33)).key;
      }

      if (rawKey === pat) rawOk++;
      if (rawKey === null) rawUnmapped++;
      if (smoothKey === pat) smoothOk++;
      if (smoothKey === null) smoothUnmapped++;
    }
  }

  console.log(
    `  Noise σ=${sigma.toFixed(3)} | Raw Acc: ${((rawOk / total) * 100).toFixed(1)}% (rej ${((rawUnmapped / total) * 100).toFixed(1)}%)` +
    ` -> Smoothed Acc: ${((smoothOk / total) * 100).toFixed(1)}% (rej ${((smoothUnmapped / total) * 100).toFixed(1)}%)`
  );
}

console.log('\n=== 3. 9-CLASS CONFUSION MATRIX AT HIGH NOISE (σ=0.009, Smoothed, n=1,800) ===');
const rngCm = makeRng(2026);
const labels = [...PalmCV.PATTERNS, 'REJ'];
const matrix = Object.fromEntries(PalmCV.PATTERNS.map(p => [p, Object.fromEntries(labels.map(l => [l, 0]))]));

for (const pat of PalmCV.PATTERNS) {
  for (let trial = 0; trial < 200; trial++) {
    const fm = new PalmCV.FeatureMean(100);
    const rot = (rngCm() - 0.5) * 110;
    let pred = null;
    for (let frame = 0; frame < 4; frame++) {
      const hand = PalmCV.generateSyntheticHand(pat, { rollDeg: rot, scalePx: 140, noiseStdNorm: 0.009, rng: rngCm });
      const g = PalmCV.geometry(hand, 1280, 720);
      pred = PalmCV.classifyFeatures(fm.update(g.features, frame * 33)).key;
    }
    matrix[pat][pred || 'REJ']++;
  }
}

console.log('True \\ Pred | ' + labels.map(l => l.padStart(4)).join(' '));
console.log('-'.repeat(14 + labels.length * 5));
for (const pat of PalmCV.PATTERNS) {
  const rowStr = labels.map(l => String(matrix[pat][l]).padStart(4)).join(' ');
  console.log(`   ${pat}     | ${rowStr}`);
}