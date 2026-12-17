# Chess Clone

A chess bot that predicts and plays Mihir's moves, tuned on his Lichess games.

## Play it
    .venv/bin/python play.py rapid white      # or: blitz, black

Type moves like `Nf3`. `ideas` shows what Mihir would probably play. `undo`, `quit`.

## How it works
1. **Opening book** from his own games (positions reached 3+ times, recent games count more, tournament games count 3x).
2. **Networks.** Three frozen human-move networks, blended. Two are steered by 128 numbers trained on his games.
3. **Mistake correction.** Tesseract makes bad moves slightly less likely, so it blunders about as often as he does.

## Results
How often the top guess is exactly his move. The first two rows are the newest games, held back from training.

| Games | Positions | Strongest generic bot | Clone | Difference (95% range) |
|---|---|---|---|---|
| Rapid | 2,019 | 53.6% | 54.5% | +0.9 (+0.1 to +1.7) |
| Blitz | 782 | 53.6% | 55.4% | +1.8 (0.0 to +3.7) |
| Tournament, over the board | 765 | 54.9% | 57.0% | +2.1 (+0.1 to +4.2) |

- His 128 numbers predict him better than those of all 100 other players tried, in rapid and in blitz.
- Blunders on held-back games: rapid 5.5% him / 6.2% clone, blitz 7.8% / 7.1%. Before the correction: 9.3% / 10.1%.

Fine print: these scores are for the networks only, without the opening book or mistake correction, and skip the first
10 half-moves. The rapid and blitz rows were scored before the final retrain on all games. The tournament row uses the final version.

## Rebuild
`prepare.py` → `prepare_study.py` → `baseline.py` → `train.py` → `train_direct.py` → `exam.py --final` → `match_mistakes.py` → `finish.py` → `check.py`, `tournament.py` (all in `src/`)

Needs `data/online.pgn`, `data/study.pgn`, and in `models/`: `enrichment.pt`, `pmn.pt`, `maia2.pt` (Hugging Face `lilvjosephtang/maia4all`)
and Maia-2's official `rapid_model.pt`. Python packages: torch, numpy, einops, chess. Tesseract at `~/chess-engine/tesseract`.

## Credits and license
Networks and method: [Maia-2](https://github.com/CSSLab/maia2) and [Maia4All](https://github.com/CSSLab/maia4all) (University of Toronto, CSSLab).
`vendor/maia4all` is their code, with the matching network trimmed to what's needed here. GPL-3.0. The rest was written with Claude.

`data/` and `models/` are never committed: the raw games contain other people's names.

## Browser version (`web/`)
Two networks instead of three, weights rounded to 8 bits (41 MB), rapid only. Scores: `src/one_network.py`, `src/check_web_recipe.py`.
Rebuild: `src/export_web.py`, `web/build.sh`, `src/check_web.py`, `node web/check.js` (must say PASS), `web/install.sh ~/tesseract-chess`.

## Download version (`native/`)
The browser version as a UCI engine for chess apps (Cute Chess, Arena, En Croissant, ...): same networks, same book,
same mistake correction, built into one file (about 44 MB). `native/net.cpp` is `web/net.cpp` without WebAssembly;
keep the two in step. `native/clone.txt` comes from `site/clone/clone.json` (`python3 native/make_data.py`).
Build: `make -C native` (Windows and Linux files: the `mihir-bot` GitHub workflow).
Options: `TopMoveOnly` (always play his most likely move instead of drawing one), `Seed` (repeatable games).
Checked against the website code: the same chances to within 1e-6 on 366 positions (networks only), and the same
full answers on 80 positions (book, networks and mistake correction).
