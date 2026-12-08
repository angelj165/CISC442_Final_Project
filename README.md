# Palm Player — Two-Hand Computer Vision Synthesizer (CISC 442)

Palm Player is a browser-based, hardware-free musical instrument inspired by Imogen Heap’s Mi.Mu Gloves. Using a webcam, it tracks both hands in real time:
- **Chord Hand (Screen-Left):** Classifies 9 finger poses using custom 2D similarity normalization ($H = S R T$), joint-angle and straightness geometry, temporal smoothing, and a hysteresis gate.
- **Expression Hand (Screen-Right):** Continuously sculpts **volume** (palm height), **pitch bend** (wrist roll angle with center deadzone), and **low-pass filter cutoff** (scale-invariant thumb–index pinch aperture).

All video processing, CV math, audio synthesis, and verification tests run locally in the browser.

## Quick Start

1. Start a local HTTP server from this directory:
   ```sh
   python3 -m http.server 8000
   python -m http.server 8000
   py -m http.server 8000
   ```

2. Go to http://localhost:8000/ to see website


## Running Tests
    node test_suite.js
