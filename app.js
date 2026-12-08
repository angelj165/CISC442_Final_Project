'use strict';

const video = document.getElementById('video');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const startButton = document.getElementById('startButton');
const cameraToggle = document.getElementById('cameraToggle');
const soundButton = document.getElementById('soundButton');
const demoButton = document.getElementById('demoButton');
const swapHandsButton = document.getElementById('swapHandsButton');
const debugToggle = document.getElementById('debugToggle');
const statusEl = document.getElementById('cameraStatus');
const placeholder = document.getElementById('placeholder');
const badge = document.getElementById('detectedBadge');
const badgeText = document.getElementById('badgeText');
const chordName = document.querySelector('.chord-name');
const chordOverline = document.querySelector('.chord-overline');
const chordDesc = document.querySelector('.chord-desc');
const rows = [...document.querySelectorAll('.map-row')];
const recordButton = document.getElementById('recordButton');
const recordStatus = document.getElementById('recordStatus');
const recordings = document.getElementById('recordings');
const cameraHint = document.getElementById('cameraHint');

// Expression HUD elements
const exprStatus = document.getElementById('exprStatus');
const meterVolBar = document.getElementById('meterVolBar');
const meterVolVal = document.getElementById('meterVolVal');
const meterPitchBar = document.getElementById('meterPitchBar');
const meterPitchVal = document.getElementById('meterPitchVal');
const meterFilterBar = document.getElementById('meterFilterBar');
const meterFilterVal = document.getElementById('meterFilterVal');

// Debug & Test UI
const debugPanel = document.getElementById('debugPanel');
const debugTelemetry = document.getElementById('debugTelemetry');
const runTestsButton = document.getElementById('runTestsButton');
const testOutput = document.getElementById('testOutput');

const chordMap = {
  '1000': { name: 'C', type: 'major', desc: 'C major', notes: [261.63, 329.63, 392.00, 523.25] },
  '1100': { name: 'G', type: 'major', desc: 'G major', notes: [196.00, 246.94, 293.66, 392.00] },
  '1110': { name: 'Am', type: 'minor', desc: 'A minor', notes: [220.00, 261.63, 329.63, 440.00] },
  '1111': { name: 'F', type: 'major', desc: 'F major', notes: [174.61, 220.00, 261.63, 349.23] },
  '0000': { name: 'Dm', type: 'minor', desc: 'D minor', notes: [146.83, 174.61, 220.00, 293.66] },
  '1010': { name: 'Em', type: 'minor', desc: 'E minor', notes: [164.81, 196.00, 246.94, 329.63] },
  '1001': { name: 'D', type: 'major', desc: 'D major', notes: [146.83, 185.00, 220.00, 293.66] },
  '1101': { name: 'A7', type: 'dominant 7', desc: 'A dominant 7', notes: [220.00, 277.18, 329.63, 392.00] },
  '0111': { name: 'E7', type: 'dominant 7', desc: 'E dominant 7', notes: [164.81, 207.65, 246.94, 311.13] }
};

// State
let cameraStream = null;
let hands = null;
let cameraTask = null;
let cameraGeneration = 0;
let demoTimer = null;
let demoStartTime = 0;

let swapHands = false;
let debugEnabled = false;
let audioEnabled = false;
let audioContext = null;
let masterGain = null;
let exprGain = null;
let chordFilter = null;
let recordingDestination = null;

// Active synth voice list: [{ oscs: OscillatorNode[], gain: GainNode }]
const activeVoices = new Set();

// CV temporal filters
const featureMean = new PalmCV.FeatureMean();
const gate = new PalmCV.Gate();
const exprSmoother = new PalmCV.ExpressionSmoother();
let lastSeen = 0;

// Default modulation state when expression hand is absent
const DEFAULT_EXPR = { volume: 0.75, pitchCents: 0, filterHz: 2600, pinchNorm: 0.70, rollDeg: 0, pinchRatio: 0.85 };
let currentExpr = { ...DEFAULT_EXPR };

// Recording state
let mediaRecorder = null;
let recordingChunks = [];
let recordingTimer = null;
let recordingStartedAt = 0;
let recordingCount = 0;

// --- Web Audio API Harmonic Synth + Real-Time Expression Bus ---
async function setupAudio() {
  if (!audioContext) {
    audioContext = new (window.AudioContext || window.webkitAudioContext)();

    // Signal chain: [Voices] -> chordFilter (Low-pass) -> exprGain (Volume) -> masterGain -> Speakers & Recorder
    chordFilter = audioContext.createBiquadFilter();
    chordFilter.type = 'lowpass';
    chordFilter.frequency.value = DEFAULT_EXPR.filterHz;
    chordFilter.Q.value = 2.8;

    exprGain = audioContext.createGain();
    exprGain.gain.value = DEFAULT_EXPR.volume;

    masterGain = audioContext.createGain();
    masterGain.gain.value = 0.55;

    chordFilter.connect(exprGain);
    exprGain.connect(masterGain);
    masterGain.connect(audioContext.destination);

    recordingDestination = audioContext.createMediaStreamDestination();
    masterGain.connect(recordingDestination);
  }
  if (audioContext.state === 'suspended') {
    await audioContext.resume();
  }
}

function applyExpressionToAudio(expr) {
  currentExpr = expr;
  if (!audioContext || !audioEnabled) return;
  const now = audioContext.currentTime;
  const tau = 0.03; // 30 ms time constant eliminates zipper noise/clicks

  exprGain.gain.setTargetAtTime(expr.volume, now, tau);
  chordFilter.frequency.setTargetAtTime(expr.filterHz, now, tau);

  for (const voice of activeVoices) {
    for (const osc of voice.oscs) {
      osc.detune.setTargetAtTime(expr.pitchCents, now, tau);
    }
  }
}

function updateExpressionUI(expr, isActive) {
  exprStatus.textContent = isActive ? 'ACTIVE · SCULPTING SOUND' : 'INACTIVE · DEFAULT MIX';
  exprStatus.classList.toggle('active', isActive);

  const volPct = Math.round(expr.volume * 100);
  meterVolBar.style.width = `${volPct}%`;
  meterVolVal.textContent = `${volPct}%`;

  const pitchPct = 50 + (expr.pitchCents / PalmCV.CFG.pitchMaxCents) * 50;
  meterPitchBar.style.width = `${Math.max(0, Math.min(100, pitchPct))}%`;
  const sign = expr.pitchCents > 1 ? '+' : '';
  meterPitchVal.textContent = `${sign}${Math.round(expr.pitchCents)} ct`;

  const filterPct = Math.round(expr.pinchNorm * 100);
  meterFilterBar.style.width = `${filterPct}%`;
  meterFilterVal.textContent = `${Math.round(expr.filterHz)} Hz`;
}

function stopNotes() {
  if (audioContext) {
    const now = audioContext.currentTime;
    for (const voice of activeVoices) {
      try {
        voice.gain.gain.cancelScheduledValues(now);
        voice.gain.gain.setValueAtTime(Math.max(0.0001, voice.gain.gain.value), now);
        voice.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
        for (const osc of voice.oscs) osc.stop(now + 0.18);
      } catch (_) {}
    }
  }
  activeVoices.clear();
  chordName.classList.remove('playing');
  chordOverline.textContent = 'READY';
}

function playChord(chord) {
  if (!audioEnabled || !audioContext) return;
  stopNotes();

  const now = audioContext.currentTime;
  chord.notes.forEach((freq, i) => {
    // Blending triangle + subtle sawtooth creates upper harmonics so low-pass filter sweeps are clearly audible
    const oscTri = audioContext.createOscillator();
    const oscSaw = audioContext.createOscillator();
    const sawMix = audioContext.createGain();
    const voiceGain = audioContext.createGain();

    oscTri.type = 'triangle';
    oscSaw.type = 'sawtooth';
    oscTri.frequency.value = freq;
    oscSaw.frequency.value = freq;
    oscTri.detune.value = currentExpr.pitchCents;
    oscSaw.detune.value = currentExpr.pitchCents;

    sawMix.gain.value = 0.22;

    const onset = now + i * 0.012;
    voiceGain.gain.setValueAtTime(0.0001, onset);
    voiceGain.gain.linearRampToValueAtTime(0.16, onset + 0.045);
    // Sustain smoothly while chord hand holds pose so right hand can sculpt pitch/volume/filter
    voiceGain.gain.setTargetAtTime(0.095, onset + 0.4, 1.2);

    oscTri.connect(voiceGain);
    oscSaw.connect(sawMix);
    sawMix.connect(voiceGain);
    voiceGain.connect(chordFilter);

    const voice = { oscs: [oscTri, oscSaw], gain: voiceGain };
    activeVoices.add(voice);

    oscTri.onended = () => {
      activeVoices.delete(voice);
      oscTri.disconnect();
      oscSaw.disconnect();
      sawMix.disconnect();
      voiceGain.disconnect();
    };

    oscTri.start(onset);
    oscSaw.start(onset);
  });

  chordName.classList.add('playing');
  chordOverline.textContent = 'NOW PLAYING';
}

function resetRecognition() {
  featureMean.reset();
  gate.reset();
  exprSmoother.reset();
  stopNotes();
  applyExpressionToAudio(DEFAULT_EXPR);
  updateExpressionUI(DEFAULT_EXPR, false);
}

// --- Recording Controls ---
function setRecordStatus(message, isError = false) {
  recordStatus.textContent = message;
  recordStatus.classList.toggle('error', isError);
}

function addRecording(blob, mimeType) {
  recordingCount++;
  const url = URL.createObjectURL(blob);
  const extension = mimeType.includes('mp4') ? 'mp4' : mimeType.includes('ogg') ? 'ogg' : 'webm';
  const item = document.createElement('div');
  item.className = 'recording-item';
  const title = document.createElement('div');
  title.className = 'recording-title';
  title.textContent = `Recording ${recordingCount}`;
  const actions = document.createElement('div');
  actions.className = 'recording-actions';
  const download = document.createElement('a');
  download.href = url;
  download.download = `palm-player-take-${recordingCount}.${extension}`;
  download.textContent = 'DOWNLOAD';
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'DELETE';
  const audio = document.createElement('audio');
  audio.controls = true;
  audio.src = url;
  audio.preload = 'metadata';

  remove.addEventListener('click', () => {
    audio.pause();
    URL.revokeObjectURL(url);
    item.remove();
    setRecordStatus('Recording deleted. Ready for another take.');
  });

  actions.append(download, remove);
  item.append(title, actions, audio);
  recordings.prepend(item);
  setRecordStatus('Recording saved in this page. Download it to keep a copy.');
}

function startRecording() {
  if (!window.MediaRecorder || !audioContext) {
    setRecordStatus('Audio recording is not supported in this browser.', true);
    return;
  }
  const formats = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
  const mimeType = formats.find(type => MediaRecorder.isTypeSupported(type));
  try {
    recordingChunks = [];
    mediaRecorder = mimeType
      ? new MediaRecorder(recordingDestination.stream, { mimeType })
      : new MediaRecorder(recordingDestination.stream);
    mediaRecorder.ondataavailable = e => { if (e.data?.size) recordingChunks.push(e.data); };
    mediaRecorder.onstop = () => {
      const type = mediaRecorder.mimeType || mimeType || 'audio/webm';
      const blob = new Blob(recordingChunks, { type });
      if (blob.size) addRecording(blob, type);
      else setRecordStatus('No chord audio captured.', true);
      recordingChunks = [];
      recordButton.disabled = !audioEnabled;
    };
    mediaRecorder.start(250);
    recordingStartedAt = Date.now();
    recordButton.classList.add('recording');
    recordButton.textContent = 'Stop recording';
    setRecordStatus('REC 00:00 · Recording chords + expression');
    recordingTimer = setInterval(() => {
      const s = Math.floor((Date.now() - recordingStartedAt) / 1000);
      setRecordStatus(`REC ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')} · Recording chords`);
    }, 500);
  } catch (err) {
    console.error(err);
    setRecordStatus('Could not start recording.', true);
  }
}

function stopRecording() {
  if (recordingTimer) { clearInterval(recordingTimer); recordingTimer = null; }
  if (mediaRecorder?.state === 'recording') {
    recordButton.disabled = true;
    mediaRecorder.stop();
  }
  recordButton.classList.remove('recording');
  recordButton.textContent = 'Start recording';
  setRecordStatus('Finishing recording…');
}

function showChord(key) {
  const chord = chordMap[key];
  if (!chord) return;
  chordName.textContent = chord.name;
  chordName.classList.remove('playing');
  void chordName.offsetWidth;
  chordName.classList.add('playing');
  chordOverline.textContent = 'CURRENT CHORD';
  chordDesc.textContent = chord.desc;
  rows.forEach(r => r.classList.toggle('active', r.dataset.gesture === key));
  playChord(chord);
}

// --- Canvas Drawing + CV Debug Vectors ---
const LINKS = [
  [0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],
  [5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],
  [13,17],[17,18],[18,19],[19,20],[0,17]
];

function drawHand(context, points, strokeColor, fillColor) {
  context.lineWidth = 2.2;
  context.strokeStyle = strokeColor;
  context.fillStyle = fillColor;
  for (const [a, b] of LINKS) {
    context.beginPath();
    context.moveTo(...points[a]);
    context.lineTo(...points[b]);
    context.stroke();
  }
  for (const q of points) {
    context.beginPath();
    context.arc(...q, 3.2, 0, Math.PI * 2);
    context.fill();
  }
}

function drawBasisAxes(context, normalized) {
  if (!normalized) return;
  const { wrist, ex, ey, scale } = normalized;
  const len = scale * 0.65;
  // eY axis (wrist -> middle MCP) in cyan
  context.lineWidth = 3;
  context.strokeStyle = '#6be6ff';
  context.beginPath();
  context.moveTo(wrist[0], wrist[1]);
  context.lineTo(wrist[0] + ey[0] * len, wrist[1] + ey[1] * len);
  context.stroke();
  // eX axis (perpendicular) in orange
  context.strokeStyle = '#ff906b';
  context.beginPath();
  context.moveTo(wrist[0], wrist[1]);
  context.lineTo(wrist[0] + ex[0] * len, wrist[1] + ex[1] * len);
  context.stroke();
}

function drawPinchChordLine(context, pixels) {
  context.save();
  context.setLineDash([5, 4]);
  context.lineWidth = 2.5;
  context.strokeStyle = '#ff906b';
  context.beginPath();
  context.moveTo(...pixels[4]);
  context.lineTo(...pixels[8]);
  context.stroke();
  context.restore();
}

// --- Core Frame Processor (Shared by Live Webcam and No-Camera Demo) ---
function processLandmarks(multiHandLandmarks, width, height, t = performance.now()) {
  lastSeen = t;
  canvas.width = width;
  canvas.height = height;
  ctx.clearRect(0, 0, width, height);

  const { chordHand, exprHand } = PalmCV.assignHands(multiHandLandmarks, swapHands);

  // 1. Process Chord Hand
  const measured = PalmCV.geometry(chordHand, width, height);
  const filtered = featureMean.update(measured.features, t);
  const pose = PalmCV.classifyFeatures(filtered);
  const event = gate.update(pose.key, t);

  if (event.stop) stopNotes();
  if (event.trigger) {
    if (audioEnabled) showChord(event.trigger);
    else {
      chordName.textContent = chordMap[event.trigger].name;
      chordDesc.textContent = `${chordMap[event.trigger].desc} (sound muted)`;
    }
  }

  // 2. Process Expression Hand (Mi.Mu-inspired Sound Sculptor)
  const rawExpr = exprHand ? PalmCV.expressionFeatures(exprHand, width, height, true) : null;
  const smoothExpr = exprSmoother.update(rawExpr, t);

  if (smoothExpr) {
    applyExpressionToAudio(smoothExpr);
    updateExpressionUI(smoothExpr, true);
  } else {
    applyExpressionToAudio(DEFAULT_EXPR);
    updateExpressionUI(DEFAULT_EXPR, false);
  }

  // 3. Draw Skeletons & Debug Overlays
  if (chordHand) {
    const pts = chordHand.map(v => [v.x * width, v.y * height]);
    drawHand(ctx, pts, '#b9fa77', '#ecffd7');
    if (debugEnabled) drawBasisAxes(ctx, measured.normalized);
  }
  if (exprHand) {
    const pts = exprHand.map(v => [v.x * width, v.y * height]);
    drawHand(ctx, pts, '#6be6ff', '#d8f9ff');
    drawPinchChordLine(ctx, pts);
    if (debugEnabled && rawExpr) drawBasisAxes(ctx, rawExpr.normalized);
  }

  // 4. Update HUD
  const handCount = (chordHand ? 1 : 0) + (exprHand ? 1 : 0);
  badge.style.display = handCount > 0 ? 'flex' : 'none';
  badgeText.textContent = handCount === 2 ? '2 HANDS · CHORD + EXPRESSION' : '1 HAND · CHORD MODE';
  rows.forEach(r => r.classList.toggle('active', r.dataset.gesture === gate.accepted));

  if (!chordHand) {
    cameraHint.textContent = 'SHOW 1 HAND FOR CHORDS · ADD 2ND HAND FOR VOLUME / PITCH / FILTER';
  } else if (pose.key) {
    const label = chordMap[pose.key].name;
    cameraHint.textContent = `${label} (${pose.pattern})${exprHand ? ' · SCULPTING LIVE' : ' · ADD 2ND HAND TO SCULPT'}${audioEnabled ? '' : ' · ENABLE SOUND'}`;
  } else {
    cameraHint.textContent = `UNMAPPED POSE (${pose.pattern}) · ADJUST FINGERS`;
  }

  // 5. Update Debug Telemetry Text
  if (debugEnabled) {
    const fNames = ['Index ', 'Middle', 'Ring  ', 'Pinky '];
    const chordBlock = measured.features
      ? `CHORD HAND | scale s=${measured.normalized.scale.toFixed(1)}px | pattern=${pose.pattern} | gate=${gate.accepted || 'none'}\n` +
        measured.features
          .map((f, i) => `  ${fNames[i]}: PIP=${f.pip.toFixed(1)}°  DIP=${f.dip.toFixed(1)}°  ratio=${f.ratio.toFixed(3)}`)
          .join('\n')
      : 'CHORD HAND | not detected';

    const exprBlock = smoothExpr
      ? `\nEXPR HAND  | roll=${smoothExpr.rollDeg.toFixed(1)}° -> pitch=${smoothExpr.pitchCents.toFixed(0)}ct | pinch=${smoothExpr.pinchRatio.toFixed(2)} -> filter=${smoothExpr.filterHz.toFixed(0)}Hz | vol=${(smoothExpr.volume * 100).toFixed(0)}%`
      : '\nEXPR HAND  | not detected (default mix active)';

    debugTelemetry.textContent = chordBlock + exprBlock;
  }
}

// Stall safeguard
setInterval(() => {
  if ((cameraStream || demoTimer) && performance.now() - lastSeen > 700) {
    resetRecognition();
    cameraHint.textContent = 'WAITING FOR CAMERA RESULTS';
  }
}, 250);

// --- Live Camera Lifecycle ---
async function startCamera() {
  stopDemo();
  if (cameraStream?.active || cameraTask) return;
  const generation = ++cameraGeneration;
  startButton.disabled = true;
  startButton.textContent = 'Starting camera…';
  try {
    if (typeof Hands === 'undefined') throw Error('MediaPipe did not load. Check internet access and reload.');
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    video.srcObject = cameraStream;
    await video.play();
    hands = new Hands({
      locateFile: file => `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`
    });
    hands.setOptions({
      maxNumHands: 2,
      modelComplexity: 1,
      minDetectionConfidence: 0.62,
      minTrackingConfidence: 0.58
    });
    hands.onResults(r => {
      if (generation === cameraGeneration) {
        processLandmarks(r.multiHandLandmarks || [], video.videoWidth || 1280, video.videoHeight || 720);
      }
    });
    placeholder.style.display = 'none';
    statusEl.textContent = 'CAMERA ON (2-HAND)';
    statusEl.classList.add('on');
    cameraToggle.disabled = false;
    startButton.textContent = 'Camera on';
    lastSeen = performance.now();

    const model = hands;
    cameraTask = (async () => {
      while (cameraStream?.active && generation === cameraGeneration) {
        if (video.readyState >= 2) await model.send({ image: video });
        await new Promise(requestAnimationFrame);
      }
    })();
    cameraTask.catch(async err => {
      console.error(err);
      await stopCamera();
      document.getElementById('permissionNote').textContent = 'Tracking failed: ' + err.message;
    });
  } catch (err) {
    await stopCamera();
    statusEl.textContent = 'CAMERA UNAVAILABLE';
    document.getElementById('permissionNote').textContent = err.message;
  }
}

async function stopCamera() {
  ++cameraGeneration;
  if (mediaRecorder?.state === 'recording') stopRecording();
  if (cameraStream) cameraStream.getTracks().forEach(t => t.stop());
  cameraStream = null;
  const pending = cameraTask, model = hands;
  cameraTask = null; hands = null;
  video.pause();
  video.srcObject = null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  resetRecognition();
  placeholder.style.display = 'flex';
  badge.style.display = 'none';
  statusEl.textContent = 'CAMERA OFF';
  statusEl.classList.remove('on');
  cameraToggle.disabled = true;
  startButton.textContent = 'Start camera';
  startButton.disabled = false;
  if (pending) try { await pending; } catch (_) {}
  if (model) try { await model.close(); } catch (_) {}
}

// --- Offline Sample Demo Mode (Runs exact CV + Audio pipeline without webcam) ---
async function toggleDemo() {
  if (demoTimer) {
    stopDemo();
    return;
  }
  if (cameraStream) await stopCamera();
  placeholder.style.display = 'none';
  statusEl.textContent = 'SAMPLE DEMO ACTIVE';
  statusEl.classList.add('on');
  demoButton.classList.add('active');
  demoButton.textContent = 'Stop sample demo';

  const progression = ['1000', '1100', '1110', '1111']; // C -> G -> Am -> F
  demoStartTime = performance.now();

  demoTimer = setInterval(() => {
    const now = performance.now();
    const elapsedSec = (now - demoStartTime) / 1000;
    const idx = Math.floor(elapsedSec / 2.6) % progression.length;
    const pattern = progression[idx];

    // Synthetic Chord Hand (screen-left) with gentle natural sway
    const chordHand = PalmCV.generateSyntheticHand(pattern, {
      width: 1280,
      height: 720,
      tx: 0.72,
      ty: 0.70,
      scalePx: 155,
      rollDeg: Math.sin(elapsedSec * 1.4) * 12
    });

    // Synthetic Expression Hand (screen-right) sweeping volume, pitch roll, and pinch filter
    const exprHand = PalmCV.generateSyntheticHand('1111', {
      width: 1280,
      height: 720,
      tx: 0.28,
      ty: 0.50 + Math.sin(elapsedSec * 1.1) * 0.26,       // Height -> Volume swell
      scalePx: 150,
      rollDeg: Math.sin(elapsedSec * 2.1) * 35,           // Wrist roll -> Pitch bend
      pinchRatio: 0.65 + Math.cos(elapsedSec * 1.7) * 0.42 // Pinch -> Filter sweep
    });

    processLandmarks([chordHand, exprHand], 1280, 720, now);
  }, 33);
}

function stopDemo() {
  if (!demoTimer) return;
  clearInterval(demoTimer);
  demoTimer = null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  resetRecognition();
  placeholder.style.display = 'flex';
  badge.style.display = 'none';
  statusEl.textContent = 'CAMERA OFF';
  statusEl.classList.remove('on');
  demoButton.classList.remove('active');
  demoButton.textContent = 'Sample demo (No cam)';
}

// --- In-Browser Verification Runner (Mirrors test_suite.js) ---
function runBrowserVerification() {
  const lines = [];
  let passed = 0, failed = 0;
  const check = (name, cond, detail = '') => {
    if (cond) { passed++; lines.push(`PASS | ${name}${detail ? ' — ' + detail : ''}`); }
    else { failed++; lines.push(`FAIL | ${name}${detail ? ' — ' + detail : ''}`); }
  };

  // 1. Similarity invariance test across rotations, scales, and aspect ratios
  let invOk = true;
  for (const pat of PalmCV.PATTERNS) {
    for (const rot of [-60, 0, 45, 135]) {
      for (const sc of [80, 160, 260]) {
        const h = PalmCV.generateSyntheticHand(pat, { width: 1280, height: 720, rollDeg: rot, scalePx: sc });
        if (PalmCV.geometry(h, 1280, 720).key !== pat) invOk = false;
      }
    }
  }
  check('Similarity Invariance (9 chords × 4 rotations × 3 scales = 108 cases)', invOk);

  // 2. Aspect ratio invariance (16:9 vs 4:3 vs portrait 9:16)
  const arHand = PalmCV.generateSyntheticHand('1101', { width: 720, height: 1280, rollDeg: 30, scalePx: 140 });
  check('Non-Square Aspect Ratio Correction (720×1280)', PalmCV.geometry(arHand, 720, 1280).key === '1101');

  // 3. Expression hand scale-invariant pinch test
  const eNear = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { scalePx: 260, pinchRatio: 0.45 }), 1280, 720);
  const eFar = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { scalePx: 95, pinchRatio: 0.45 }), 1280, 720);
  check('Scale-Invariant Pinch Filter', Math.abs(eNear.filterHz - eFar.filterHz) < 1e-6, `${eNear.filterHz.toFixed(1)}Hz vs ${eFar.filterHz.toFixed(1)}Hz`);

  // 4. Wrist roll deadzone & pitch bend symmetry
  const eFlat = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { rollDeg: 4 }), 1280, 720);
  const eTiltPos = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { rollDeg: 45 }), 1280, 720);
  const eTiltNeg = PalmCV.expressionFeatures(PalmCV.generateSyntheticHand('1111', { rollDeg: -45 }), 1280, 720);
  check('Pitch Deadzone (±8°) & Symmetry (±200ct)', eFlat.pitchCents === 0 && Math.abs(eTiltPos.pitchCents - 200) < 1e-3 && Math.abs(eTiltNeg.pitchCents + 200) < 1e-3);

  // 5. Temporal gate rejects transient flicker (<180ms)
  const g = new PalmCV.Gate(180, 220);
  const r1 = g.update('1000', 0), r2 = g.update('1000', 120), r3 = g.update('1100', 140), r4 = g.update('1100', 330);
  check('Temporal Gate Rejects <180ms Flicker', r1.trigger === null && r2.trigger === null && r3.trigger === null && r4.trigger === '1100');

  // 6. Quick Monte Carlo noise benchmark (450 noisy frames)
  let seed = 42;
  const rng = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  let rawHits = 0, smoothHits = 0, total = 0;
  for (const pat of PalmCV.PATTERNS) {
    for (let trial = 0; trial < 50; trial++) {
      const fm = new PalmCV.FeatureMean(100);
      let smoothedPose = null;
      let rawPose = null;
      const rot = (rng() - 0.5) * 90;
      for (let f = 0; f < 4; f++) {
        const h = PalmCV.generateSyntheticHand(pat, { rollDeg: rot, noiseStdNorm: 0.008, rng });
        const geom = PalmCV.geometry(h, 1280, 720);
        rawPose = geom.key;
        smoothedPose = PalmCV.classifyFeatures(fm.update(geom.features, f * 33)).key;
      }
      if (rawPose === pat) rawHits++;
      if (smoothedPose === pat) smoothHits++;
      total++;
    }
  }
  const rawAcc = ((rawHits / total) * 100).toFixed(1);
  const smoothAcc = ((smoothHits / total) * 100).toFixed(1);
  check('Monte Carlo Noise Benchmark (σ=0.008, n=450)', smoothHits >= rawHits, `Raw ${rawAcc}% -> Smoothed ${smoothAcc}%`);

  lines.push(`\nSummary: ${passed}/${passed + failed} checks passed. Run "node test_suite.js" for full 1,800-trial Confusion Matrix.`);
  testOutput.hidden = false;
  testOutput.textContent = lines.join('\n');
}

// --- Event Wiring ---
startButton.addEventListener('click', startCamera);
cameraToggle.addEventListener('click', stopCamera);
demoButton.addEventListener('click', toggleDemo);

swapHandsButton.addEventListener('click', () => {
  swapHands = !swapHands;
  swapHandsButton.classList.toggle('active', swapHands);
  swapHandsButton.textContent = swapHands ? 'Hands: Swapped' : 'Swap hands';
  resetRecognition();
});

debugToggle.addEventListener('click', () => {
  debugEnabled = !debugEnabled;
  debugPanel.hidden = !debugEnabled;
  debugToggle.classList.toggle('active', debugEnabled);
  debugToggle.textContent = debugEnabled ? 'CV Debug: On' : 'CV Debug: Off';
});

runTestsButton.addEventListener('click', runBrowserVerification);

soundButton.addEventListener('click', async () => {
  try {
    await setupAudio();
    audioEnabled = !audioEnabled;
    resetRecognition();
    soundButton.textContent = audioEnabled ? 'Mute sound' : 'Enable sound';
    recordButton.disabled = !audioEnabled;
    if (!audioEnabled && mediaRecorder?.state === 'recording') stopRecording();
    setRecordStatus(audioEnabled ? 'Ready to record generated audio.' : 'Sound muted.');
  } catch (err) {
    setRecordStatus('Could not enable sound: ' + err.message, true);
  }
});

recordButton.addEventListener('click', () =>
  mediaRecorder?.state === 'recording' ? stopRecording() : startRecording()
);

document.getElementById('editButton').addEventListener('click', () => {
  document.querySelector('.map-list').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

// Draw finger silhouettes in chord guide
rows.forEach(row => {
  const pattern = row.dataset.gesture;
  row.querySelectorAll('.shape b').forEach((finger, i) => {
    if (i > 0 && pattern[i - 1] === '1') finger.classList.add('up');
  });
});