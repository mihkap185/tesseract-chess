# Site data

- `openings.json`: opening names from the Lichess opening list (github.com/lichess-org/chess-openings, CC0 1.0),
  keyed by position (first four FEN fields). Built with `web/tools/make_openings.js`.
- `puzzles.json`: puzzles from Tesseract's own games, `[fen, "mistake solution...", rating]`.
  Made with `web/tools/make_puzzles.py`, rated with `web/tools/rate_puzzles.py` (rating = the weakest web level that
  finds the first move), packed with `web/tools/pack_puzzles.py`. GPL-3.0, like the rest of the site.
