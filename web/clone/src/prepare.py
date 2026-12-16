"""Stage 0: turn the Lichess export into training positions.

Every row is one position where Mihir had to move, plus the move he played.
Opponent names are never stored.
"""
import collections, json, pathlib, re, sys
import chess, chess.pgn
import numpy as np
import torch

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "vendor"))
from maia4all.chess_utils import board_to_tensor, get_all_possible_moves

ME = "mihkap"
SKIP_PLIES = 10        # opening book handles these; the model never trained on them
MIN_SECONDS = 30       # drop time scrambles, same rule the model was trained with
TEST_GAMES = {"rapid": 75, "blitz": 40}   # newest games, the final exam
VAL_GAMES = {"rapid": 40, "blitz": 25}    # next newest, used to pick settings


def speed(tc):
    """Lichess's own rule: base + 40 * increment. Classical counts as rapid here."""
    m = re.fullmatch(r"(\d+)\+(\d+)", tc or "")
    if not m:
        return None
    s = int(m[1]) + 40 * int(m[2])
    return None if s < 180 else "blitz" if s < 480 else "rapid"


def mirror(board, move):
    """Show every position as if White is to move, like the training data."""
    if board.turn == chess.WHITE:
        return board.copy(stack=False), move
    return board.mirror(), chess.Move(
        chess.square_mirror(move.from_square), chess.square_mirror(move.to_square), move.promotion)


def load_games(path, why):
    out = []
    with open(path, encoding="utf-8") as f:
        while (g := chess.pgn.read_game(f)) is not None:
            h = g.headers
            if h.get("Variant", "Standard") != "Standard" or "FEN" in h:
                why["custom start"] += 1; continue
            if "BOT" in (h.get("WhiteTitle"), h.get("BlackTitle")) or "lichess AI" in h["White"] + h["Black"]:
                why["against a bot"] += 1; continue
            sp = speed(h.get("TimeControl"))
            if sp is None:
                why["other time control"] += 1; continue
            if not any(True for _ in g.mainline_moves()):
                why["no moves"] += 1; continue
            out.append((h["UTCDate"] + " " + h["UTCTime"], sp, g))
    return sorted(out, key=lambda x: x[0])


def main():
    why, rows = collections.Counter(), []
    games = load_games(ROOT / "data/online.pgn", why)
    vocab = {m: i for i, m in enumerate(get_all_possible_moves())}
    order = collections.defaultdict(list)
    for i, (_, sp, _) in enumerate(games):
        order[sp].append(i)
    split = {}
    for sp, idx in order.items():
        t, v = TEST_GAMES[sp], VAL_GAMES[sp]
        for k, i in enumerate(reversed(idx)):
            split[i] = "test" if k < t else "val" if k < t + v else "train"

    book, drops = [], collections.Counter()
    for i, (when, sp, g) in enumerate(games):
        h = g.headers
        me = chess.WHITE if h["White"].lower() == ME else chess.BLACK
        elo = lambda c: int(re.sub(r"\D", "", h.get("WhiteElo" if c else "BlackElo", "")) or 1500)
        board, clocks = g.board(), {True: None, False: None}
        for ply, node in enumerate(g.mainline()):
            turn, move = board.turn, node.move
            if turn == me:
                if ply < 24:
                    book.append(dict(game=i, split=split[i], speed=sp, date=when, color="w" if me else "b",
                                     key=" ".join(board.fen().split()[:4]), move=move.uci()))
                c1, c2 = clocks[turn], clocks[not turn]
                if ply < SKIP_PLIES:
                    drops["opening"] += 1
                elif c1 is None or c2 is None:
                    drops["no clock"] += 1
                elif min(c1, c2) < MIN_SECONDS:
                    drops["under 30 seconds"] += 1
                else:
                    b, m = mirror(board, move)
                    after = b.copy(stack=False); after.push(m)
                    rows.append(dict(game=i, split=split[i], speed=sp, date=when, ply=ply, elo=elo(me),
                                     opp=elo(not me), fen=b.fen(), label=vocab[m.uci()],
                                     before=board_to_tensor(b).bool(), after=board_to_tensor(after).bool()))
            clocks[turn] = node.clock()
            board.push(move)

    torch.save(dict(
        before=torch.stack([r.pop("before") for r in rows]), after=torch.stack([r.pop("after") for r in rows]),
        meta=rows), ROOT / "data/positions.pt")
    (ROOT / "data/book.json").write_text(json.dumps(book))
    print("games skipped:", dict(why)); print("positions dropped:", dict(drops))
    c = collections.Counter((r["speed"], r["split"]) for r in rows)
    for sp in ("rapid", "blitz"):
        n = collections.Counter(split[i] for i in order[sp])
        for s in ("train", "val", "test"):
            e = [r["elo"] for r in rows if r["speed"] == sp and r["split"] == s]
            d = [r["date"][:10] for r in rows if r["speed"] == sp and r["split"] == s]
            print(f"{sp:6} {s:5} games {n[s]:4} positions {c[sp, s]:6} rating {min(e)}-{max(e)} {min(d)} to {max(d)}")


if __name__ == "__main__":
    main()
