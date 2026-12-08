(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PalmCV = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PATTERNS = ['1000', '1100', '1110', '1111', '0000', '1010', '1001', '1101', '0111'];

  const CFG = {
    straightAngle: 155,
    bentAngle: 125,
    straightRatio: 0.88,
    bentRatio: 0.72,
    holdMs: 180,
    releaseMs: 220,
    windowMs: 100,
    // Second-hand (Mi.Mu-inspired) expression thresholds
    volTopY: 0.18,
    volBottomY: 0.82,
    volMin: 0.08,
    volMax: 1.0,
    rollDeadzoneDeg: 8,
    rollMaxDeg: 45,
    pitchMaxCents: 200,
    pinchMinRatio: 0.20,
    pinchMaxRatio: 1.15,
    filterMinHz: 280,
    filterMaxHz: 6000,
    exprTauMs: 75
  };

  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const norm = a => Math.hypot(a[0], a[1]);
  const dist = (a, b) => norm(sub(a, b));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function angle(a, b, c) {
    const u = sub(a, b);
    const v = sub(c, b);
    const den = norm(u) * norm(v);
    return den < 1e-10 ? NaN : Math.acos(clamp(dot(u, v) / den, -1, 1)) * 180 / Math.PI;
  }

  function transform(H, p) {
    return [
      H[0][0] * p[0] + H[0][1] * p[1] + H[0][2],
      H[1][0] * p[0] + H[1][1] * p[1] + H[1][2]
    ];
  }

  /**
   * Normalizes 21 hand landmarks into a hand-centered, rotation- and scale-invariant frame.
   * First undoes aspect-ratio distortion by scaling x/y back to equal pixel units,
   * then constructs a 2D similarity transform H = S * R * T (NOT a full projective homography).
   */
  function normalize(landmarks, width, height) {
    if (
      !Array.isArray(landmarks) ||
      landmarks.length !== 21 ||
      !(width > 0 && height > 0) ||
      !landmarks.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    ) {
      return null;
    }

    const pixels = landmarks.map(p => [p.x * width, p.y * height]);
    const wrist = pixels[0];
    const v = sub(pixels[9], wrist); // Wrist -> Middle MCP defines palm scale and orientation
    const s = norm(v);

    // Reject degenerate or heavily edge-on hands (foreshortened palm width)
    if (s < 1e-6 || dist(pixels[5], pixels[17]) / s < 0.12) return null;

    const ey = [v[0] / s, v[1] / s];
    const ex = [v[1] / s, -v[0] / s];
    const H = [
      [ex[0] / s, ex[1] / s, -dot(ex, wrist) / s],
      [ey[0] / s, ey[1] / s, -dot(ey, wrist) / s],
      [0, 0, 1]
    ];

    return {
      points: pixels.map(p => transform(H, p)),
      pixels,
      H,
      scale: s,
      wrist,
      ex,
      ey
    };
  }

  /**
   * Computes PIP angle, DIP angle, and chord-to-arc straightness ratio for
   * index (5..8), middle (9..12), ring (13..16), and pinky (17..20).
   */
  function features(points) {
    return [5, 9, 13, 17].map(m => {
      const [a, b, c, d] = points.slice(m, m + 4);
      const arcLength = dist(a, b) + dist(b, c) + dist(c, d);
      return {
        pip: angle(a, b, c),
        dip: angle(b, c, d),
        ratio: arcLength > 1e-10 ? dist(a, d) / arcLength : NaN
      };
    });
  }

  function classifyFeatures(fs, config = CFG) {
    if (!fs || fs.some(f => ![f.pip, f.dip, f.ratio].every(Number.isFinite))) {
      return { key: null, pattern: '????' };
    }
    const states = fs.map(f =>
      f.pip >= config.straightAngle && f.dip >= config.straightAngle && f.ratio >= config.straightRatio
        ? '1'
        : f.pip <= config.bentAngle || f.dip <= config.bentAngle || f.ratio <= config.bentRatio
          ? '0'
          : '?'
    );
    const pattern = states.join('');
    return { pattern, key: PATTERNS.includes(pattern) ? pattern : null };
  }

  function geometry(landmarks, width, height, config = CFG) {
    const normalized = normalize(landmarks, width, height);
    if (!normalized) return { key: null, pattern: '????', features: null, normalized: null };
    const fs = features(normalized.points);
    return { ...classifyFeatures(fs, config), features: fs, normalized };
  }

  /**
   * Extracts Mi.Mu-inspired continuous sound-sculpting parameters from the Expression Hand:
   *  1. Volume (gain)      <- Normalized vertical palm height in frame
   *  2. Pitch Bend (cents) <- Wrist roll angle relative to vertical (with center deadzone)
   *  3. Filter Cutoff (Hz) <- Scale-invariant thumb-tip to index-tip pinch aperture (log-mapped)
   */
  function expressionFeatures(landmarks, width, height, isMirrored = true, config = CFG) {
    const normalized = normalize(landmarks, width, height);
    if (!normalized) return null;

    const { pixels, scale } = normalized;

    // 1. Vertical height (average of wrist and middle MCP in normalized image coordinates)
    const centerY = (landmarks[0].y + landmarks[9].y) * 0.5;
    const heightNorm = clamp((config.volBottomY - centerY) / (config.volBottomY - config.volTopY), 0, 1);
    const volume = config.volMin + heightNorm * (config.volMax - config.volMin);

    // 2. Wrist roll angle relative to upright (-y axis in pixel space)
    const dx = pixels[9][0] - pixels[0][0];
    const dy = pixels[9][1] - pixels[0][1];
    const visualDx = isMirrored ? -dx : dx;
    const rollDeg = Math.atan2(visualDx, -dy) * 180 / Math.PI;

    let pitchCents = 0;
    const absRoll = Math.abs(rollDeg);
    if (absRoll > config.rollDeadzoneDeg) {
      const effective = clamp(
        (absRoll - config.rollDeadzoneDeg) / (config.rollMaxDeg - config.rollDeadzoneDeg),
        0,
        1
      );
      pitchCents = Math.sign(rollDeg) * effective * config.pitchMaxCents;
    }

    // 3. Scale-invariant pinch aperture (thumb tip #4 to index tip #8 divided by palm scale)
    const pinchRatio = dist(pixels[4], pixels[8]) / scale;
    const pinchNorm = clamp(
      (pinchRatio - config.pinchMinRatio) / (config.pinchMaxRatio - config.pinchMinRatio),
      0,
      1
    );
    // Exponential mapping matches human logarithmic pitch/frequency perception
    const filterHz = config.filterMinHz * Math.pow(config.filterMaxHz / config.filterMinHz, pinchNorm);

    return {
      volume,
      heightNorm,
      rollDeg,
      pitchCents,
      pinchRatio,
      pinchNorm,
      filterHz,
      normalized
    };
  }

  /**
   * Assigns detected hands to Chord vs. Expression roles using screen-space X sorting.
   * This avoids MediaPipe handedness flip jitter on rotated or partially occluded hands.
   * In mirrored selfie view, larger raw x appears on the LEFT side of the screen.
   */
  function assignHands(multiHandLandmarks, swapHands = false) {
    if (!Array.isArray(multiHandLandmarks) || multiHandLandmarks.length === 0) {
      return { chordHand: null, exprHand: null };
    }
    if (multiHandLandmarks.length === 1) {
      return { chordHand: multiHandLandmarks[0], exprHand: null };
    }
    const sorted = [...multiHandLandmarks].sort((a, b) => b[0].x - a[0].x);
    return swapHands
      ? { chordHand: sorted[1], exprHand: sorted[0] }
      : { chordHand: sorted[0], exprHand: sorted[1] };
  }

  class FeatureMean {
    constructor(windowMs = CFG.windowMs) {
      this.windowMs = windowMs;
      this.reset();
    }
    reset() {
      this.samples = [];
    }
    update(fs, t) {
      if (!fs) {
        this.reset();
        return null;
      }
      this.samples.push({ t, fs });
      this.samples = this.samples.filter(s => t - s.t <= this.windowMs);
      return fs.map((_, i) =>
        Object.fromEntries(
          ['pip', 'dip', 'ratio'].map(k => [
            k,
            this.samples.reduce((sum, s) => sum + s.fs[i][k], 0) / this.samples.length
          ])
        )
      );
    }
  }

  /**
   * Framerate-independent Exponential Moving Average (EMA) for continuous expression signals.
   * alpha = 1 - exp(-dt / tauMs)
   */
  class ExpressionSmoother {
    constructor(tauMs = CFG.exprTauMs) {
      this.tauMs = tauMs;
      this.reset();
    }
    reset() {
      this.state = null;
      this.lastT = null;
    }
    update(meas, t) {
      if (!meas) {
        this.reset();
        return null;
      }
      if (!this.state || this.lastT === null) {
        this.state = {
          volume: meas.volume,
          pitchCents: meas.pitchCents,
          filterHz: meas.filterHz,
          pinchNorm: meas.pinchNorm,
          rollDeg: meas.rollDeg,
          pinchRatio: meas.pinchRatio
        };
        this.lastT = t;
        return { ...this.state };
      }
      const dt = Math.max(0, t - this.lastT);
      this.lastT = t;
      const alpha = dt === 0 ? 1 : 1 - Math.exp(-dt / this.tauMs);
      for (const k of Object.keys(this.state)) {
        this.state[k] = this.state[k] + alpha * (meas[k] - this.state[k]);
      }
      return { ...this.state };
    }
  }

  class Gate {
    constructor(holdMs = CFG.holdMs, releaseMs = CFG.releaseMs) {
      this.holdMs = holdMs;
      this.releaseMs = releaseMs;
      this.reset();
    }
    reset() {
      this.candidate = null;
      this.since = null;
      this.accepted = null;
      this.missingSince = null;
    }
    update(key, t) {
      if (key === null) {
        this.candidate = null;
        this.since = null;
        if (this.missingSince === null) this.missingSince = t;
        if (t - this.missingSince >= this.releaseMs) {
          const stop = this.accepted !== null;
          this.accepted = null;
          return { trigger: null, stop };
        }
        return { trigger: null, stop: false };
      }
      this.missingSince = null;
      if (key !== this.candidate) {
        this.candidate = key;
        this.since = t;
      }
      if (t - this.since >= this.holdMs && key !== this.accepted) {
        this.accepted = key;
        return { trigger: key, stop: false };
      }
      return { trigger: null, stop: false };
    }
  }

  /**
   * Forward-kinematics synthetic 21-landmark hand generator.
   * Used both for automated invariance/Monte Carlo testing and No-Camera Sample Demo mode.
   */
  function generateSyntheticHand(pattern = '1000', opts = {}) {
    const {
      width = 1280,
      height = 720,
      tx = 0.65,        // Normalized raw x (0.65 appears on left side in mirrored view)
      ty = 0.72,        // Normalized raw y
      scalePx = 150,
      rollDeg = 0,      // Visual clockwise tilt in mirrored view
      isMirrored = true,
      pinchRatio = 0.75,
      noiseStdNorm = 0, // Gaussian noise std dev in normalized [0,1] coords
      rng = Math.random
    } = opts;

    const gauss = () => {
      const u1 = Math.max(1e-12, rng());
      const u2 = rng();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    };

    // Build local coordinates where wrist = (0,0) and middle MCP = (0,1)
    const local = new Array(21);
    local[0] = [0, 0];

    const mcps = [
      [-0.36, 0.95], // Index (5)
      [0.00, 1.00],  // Middle (9)
      [0.34, 0.94],  // Ring (13)
      [0.66, 0.82]   // Pinky (17)
    ];

    for (let f = 0; f < 4; f++) {
      const base = 5 + f * 4;
      const [u, w] = mcps[f];
      const up = pattern[f] === '1';
      local[base] = [u, w];
      if (up) {
        local[base + 1] = [u, w + 0.40];
        local[base + 2] = [u, w + 0.68];
        local[base + 3] = [u, w + 0.90];
      } else {
        local[base + 1] = [u, w + 0.34];
        local[base + 2] = [u + 0.20, w + 0.20];
        local[base + 3] = [u + 0.12, w - 0.02];
      }
    }

    // Thumb (1..4), placing thumb tip at exact pinchRatio distance from index tip (8)
    local[1] = [-0.28, 0.28];
    local[2] = [-0.50, 0.56];
    local[3] = [-0.64, 0.82];
    const idxTip = local[8];
    local[4] = [idxTip[0] - pinchRatio, idxTip[1]];

    // Invert similarity transform into pixel space, then normalize by (width, height)
    const rawRollRad = ((isMirrored ? -rollDeg : rollDeg) * Math.PI) / 180;
    const ey = [Math.sin(rawRollRad), -Math.cos(rawRollRad)];
    const ex = [ey[1], -ey[0]];
    const wristPx = [tx * width, ty * height];

    return local.map(([u, w]) => {
      const px = wristPx[0] + (u * ex[0] + w * ey[0]) * scalePx;
      const py = wristPx[1] + (u * ex[1] + w * ey[1]) * scalePx;
      const nx = px / width + (noiseStdNorm ? gauss() * noiseStdNorm : 0);
      const ny = py / height + (noiseStdNorm ? gauss() * noiseStdNorm : 0);
      return { x: nx, y: ny, z: 0 };
    });
  }

  return {
    PATTERNS,
    CFG,
    angle,
    transform,
    normalize,
    features,
    classifyFeatures,
    geometry,
    expressionFeatures,
    assignHands,
    FeatureMean,
    ExpressionSmoother,
    Gate,
    generateSyntheticHand
  };
}));