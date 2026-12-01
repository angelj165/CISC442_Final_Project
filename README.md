# Palm Player

Palm Player is a small browser instrument that uses a webcam to recognize hand poses and play synthesized chords. Camera frames are processed in the browser and are not uploaded.

## Run locally

From this folder, start a local web server:

```sh
python3 -m http.server 8000
```

Open [http://localhost:8000](http://localhost:8000), allow camera access, then select **Enable sound**. Keep the terminal window open while using the app.

## Chord gestures

Raise the listed fingers; the thumb is ignored.

| Chord | Gesture |
| --- | --- |
| C major | Index |
| G major | Index + middle |
| A minor | Index + middle + ring |
| F major | Index + middle + ring + pinky |
| D minor | Closed hand |
| E minor | Index + ring |
| D major | Index + pinky |
| A7 | Index + middle + pinky |
| E7 | Middle + ring + pinky |

Hold a pose briefly to trigger its chord. Other poses fall back to a chord based on how many fingers are raised.

## Recording

Select **Enable sound**, then **Start recording** to capture the generated chord audio. Stop the take to play it back, download it, or delete it from the page. Recordings are kept in the current page session unless downloaded; they are not uploaded.

## Files

- `index.html` — page structure and hand pose map
- `styles.css` — layout and styling
- `app.js` — webcam tracking, gesture matching, audio synthesis, and recording

Hand tracking is loaded from MediaPipe Hands on jsDelivr.
