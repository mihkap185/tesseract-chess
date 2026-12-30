# Tesseract

A UCI chess engine written in C++20 with an NNUE evaluation.

**Play it in your browser: https://tesseract-chess.pages.dev** (ten levels, runs locally via WebAssembly).

- **Author:** Mihir (USA)
- **AI-built:** yes (written with Claude)
- **License:** MIT for the engine. The website (everything in `web/`) is GPL-3.0, because its Mihir bot is built on Maia4All.

All code is original: move generation, search, evaluation, the NNUE trainer, and the training data, which
comes only from Tesseract's own self-play (no Stockfish or other engines' data or nets).

## Download

Binaries are on the [Releases](../../releases) page ([Tesseract 1.3](../../releases/tag/v1.3)):

| File | For |
|---|---|
| `*-windows-x64-avx2.exe`, `*-linux-x64-avx2` | Most CPUs since about 2015 (Intel Haswell / AMD Zen or newer). Use this one if it runs. |
| `*-windows-x64-sse41.exe`, `*-linux-x64-sse41` | Older x86-64 CPUs. |
| `tesseract-1.3-macos` | Any Mac (one file for Apple Silicon and Intel). |

On a Mac or Linux, make the download runnable once: `chmod +x <file>`. On a Mac, also run
`xattr -d com.apple.quarantine <file>`, because the files are not signed by Apple.

### Mihir bot

The website's Mihir bot (a bot that plays like Mihir, mistakes included) is also a UCI engine:
[Mihir bot 1.0.1](../../releases/tag/mihir-bot-v1.0.1) for Windows, Linux, and Mac (Apple Silicon or Intel), about 45 MB
each with everything built in. GPL-3.0, built on [Maia-2](https://github.com/CSSLab/maia2) and
[Maia4All](https://github.com/CSSLab/maia4all). Source and details: [`web/clone`](web/clone#download-version-native).
Build it yourself with `make -C web/clone/native`.

## Strength

Estimated about **3400** on the CCRL Blitz scale (our own testing, not an official rating). Tesseract 1.2 scored
125 wins, 121 draws and 54 losses in 300 games, which works out to about 3466 ± 32. We say 3400 to stay on the safe side:
the games were faster than CCRL's (20s+0.2s) and played on an Apple chip. 1 thread, 128 MB hash, 60 games each:

| Opponent | CCRL Blitz (Dec 25, 2026) | 1.2 | 1.1 |
|---|---|---|---|
| Black Marlin 5.0 | 3283 | 67.5% (+26 =29 -5) | 74.2% (+34 =21 -5) |
| Lynx 1.10.0 | 3292 | 72.5% (+33 =21 -6) | 74.2% (+36 =17 -7) |
| Avalanche 2.1.0 | 3391 | 63.3% (+26 =24 -10) | 61.7% (+23 =28 -9) |
| Velvet 5.1.0 | 3436 | 51.7% (+20 =22 -18) | 55.8% (+23 =21 -16) |
| Leorik 3.2 | 3489 | 54.2% (+20 =25 -15) | 45.8% (+15 =25 -20) |

Version 1.1 came out about the same in this test (about 3470). Head to head, 1.2 scored +39 ± 15 Elo against 1.1
(1000 games at 8s+0.08s, 1 thread: 301 wins, 510 draws, 189 losses), so that gain has not shown up against other engines yet.

Version 1.3 scored +20 ± 15 Elo against 1.2 (1000 games at 8s+0.08s, 1 thread: 263 wins, 533 draws, 204 losses). Four of those
games were lost on time because the computer went to sleep; without them it is between +19 and +22. 1.3 has not played the
other engines yet.

Stockfish at limited strength gives a lower estimate, a bit above 3200. Version 1.0, 1 thread, 10s+0.1s, 200 games each:

| Opponent | Score | Elo diff |
|---|---|---|
| Stockfish 19, `UCI_Elo=3000` | 71.5% (+129 =28 -43) | +160 ± 49 |
| Stockfish 19, `UCI_Elo=3190` | 54.2% (+87 =43 -70) | +30 ± 43 |

Lazy SMP: 4 threads vs 1 thread at 8s+0.08s scored +173 ± 55 Elo (100 games).

## Use

Tesseract speaks UCI. Add the binary as an engine in any chess GUI (Cute Chess, Arena, Banksia, En Croissant, ...).

| Option | Default | Range | |
|---|---|---|---|
| Hash | 64 | 1–32768 | transposition table size in MB |
| Threads | 1 | 1–64 | search threads (Lazy SMP) |
| Move Overhead | 30 | 0–5000 | ms reserved per move for GUI/network lag |
| EvalFile | embedded | | load a different `.nnue` network |
| UseNNUE | true | | `false` uses the hand-written evaluation |
| Ponder | false | | the GUI may let it think on the opponent's time |

No opening book or tablebases.

Extra commands: `bench [depth]`, `perftsuite`, `selftest`, `nnuecheck`, `d` (print board), `eval`,
`go perft N`, `datagen <file> <positions> <threads> <nodes> <seed>`.

## Build

```sh
make                              # ./tesseract for this machine, net embedded
make ARCH=-march=x86-64-v3        # portable AVX2 build
make ARCH=-march=x86-64-v2        # portable SSE4 build
make match train                  # testing and training tools
```

Needs clang or gcc with C++20.

## How it works

- **Board:** bitboards with magic bitboards for sliders, 16-bit moves, incremental Zobrist hashing.
  Perft matches all standard test positions.
- **Search:** iterative deepening, aspiration windows, principal variation search, transposition table
  (3-entry buckets with aging), quiescence search with SEE pruning, null-move pruning, reverse futility pruning,
  razoring, ProbCut, internal iterative reduction, late move reductions and pruning, futility and SEE pruning,
  singular / double / negative extensions, killer, counter-move, butterfly, capture and continuation histories,
  pawn and non-pawn correction histories, Lazy SMP. Search parameters tuned with SPSA.
- **Evaluation:** NNUE `(768 -> 512) x 2 -> 1`, SCReLU, 8 material output buckets, integer inference
  (NEON / AVX2 / SSE), accumulators updated incrementally.
- **Training:** `tools/train.cpp`, a multi-threaded C++ trainer (Adam, cosine learning rate). Seven rounds of
  self-play data generation and retraining, starting from a hand-written evaluation, about 44M positions for the final net.
- **Testing:** `tools/match.cpp` plays engine-vs-engine matches in parallel with random balanced openings and
  reports Elo with a pentanomial SPRT. Every change was kept only if it passed.
