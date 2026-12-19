# Hearts — browser demo

Playable Hearts (J♦ = −10 variant) demo for willhar.com. Zero build step:
plain HTML/CSS/JS, drop-in compatible with the site's design (black
background, amber monospace, noise canvas). The RL bots run entirely
in-browser: checkpoints are exported to ONNX and executed with
onnxruntime-web, so the demo works on any static host (including
GitHub Pages) with no server.

## Run locally

From the repo root:

```
python3 -m http.server 8000
# open http://localhost:8000/hearts/
```

## Files

- `engine.js` — JS port of the Python engine (`hearts_project/fast_engine.py` +
  `passing.py`). Same rules: pass 3 (LEFT→RIGHT→ACROSS→KEEP rotation),
  J♦ = −10, hearts broken when forced, Q♠ = 13, shoot-the-moon,
  first-trick restrictions, follow suit, lowest club force-lead.
- `features.js` — JS port of `hearts_project/features.py` (play phase,
  `passing` / `passing_played` layouts). Verified bit-identical against
  Python by `tests/js_features_parity.cjs` (446 fixtures, max diff 0).
- `bots.js` — random + heuristic bots, `heuristicPass`, and the local
  ONNX bots (`mlp4m` = MLP-4M run 3, `champ` = 228-d passing MLP).
  Inference is lazy-loaded from the jsDelivr CDN; on any load failure
  the bots fall back to the heuristic. Play phase only — passing stays
  the JS heuristic.
- `models/mlp4m.onnx`, `models/champ.onnx` — exported by
  `hearts_project/export_onnx.py` (re-run after retraining, then copy
  the files here).
- `ui.js` — game controller: pass selection UI, trick play, scoreboard,
  hand/match summaries, noise + scramble-link site effects.
- `style.css` — site-matched styling; responsive (desktop / mobile portrait /
  mobile landscape two-column layout).

The old `hearts_project/bot_server.py` (:8124) is no longer used by the
site; it remains for local Python-side testing only.

## Rules fidelity

`engine.js` is verified bit-for-bit against the Python engine by
`hearts_project/tests/js_differential.cjs` (replays seeded fixtures from
`fast_engine` + `passing`, compares every step's state and legal-action sets)
and `js_smoke.cjs` (12 full matches with legality invariants). Re-run after
changing engine code:

```
cd ~/Desktop/hearts_project
PYTHONPATH=. .venv/bin/python tests/gen_js_fixtures.py
node tests/js_differential.cjs
node tests/js_smoke.cjs
```

## Built-in test hooks (URL params)

- `?autotest=full&fast` — plays a whole match headlessly (bots for the human
  seat too) and writes PASS/FAIL lines to a green debug panel.
- `?autotest=shot&shot=trick|pass|modal|rules&fast` — stops at a specific UI state (`shot=pass` shows 2 cards selected; a 3rd auto-confirms the pass)
  for screenshots.
- `?fast` — scales all animation delays down (used with the hooks above).
- `&clean` — routes autotest logs to the console instead of the on-page debug
  panel (for clean screenshots).

## Notes

- Match ends when someone reaches 100+ points; lowest score wins.
- Seat 0 is the human (bottom); seats play counter-clockwise (West → North → East).
- `window.__hearts` exposes the live game state in devtools.