"""Tournament games: opening book rows, plus a separate small exam. No names are stored."""
import json, re
import chess.pgn
from prepare import *

ME_OTB = re.compile(r"mihir\s*k|kapoor|mihkap", re.I)
agree = total = 0
book, rows, games = [], [], 0
vocab = {m: i for i, m in enumerate(get_all_possible_moves())}
with open(ROOT / "data/study.pgn", encoding="utf-8") as f:
    while (g := chess.pgn.read_game(f)) is not None:
        h = g.headers
        if not any(True for _ in g.mainline_moves()):
            continue
        w, b = bool(ME_OTB.search(h["White"])), bool(ME_OTB.search(h["Black"]))
        facing = h.get("Orientation", "").lower()
        if w != b:
            me = w; total += 1; agree += facing == ("white" if me else "black")
        else:
            me = facing == "white"
        board = g.board(); games += 1
        date = next((x for x in (h.get("UTCDate"), h.get("Date")) if x and "?" not in x), "2025.06.01")
        for ply, node in enumerate(g.mainline()):
            if board.turn == me:
                if ply < 24:
                    book.append(dict(split="study", speed="otb", date=date, color="w" if me else "b",
                                     key=" ".join(board.fen().split()[:4]), move=node.move.uci()))
                if ply >= SKIP_PLIES:
                    x, m = mirror(board, node.move)
                    rows.append(dict(game=games, fen=x.fen(), label=vocab[m.uci()], ply=ply, before=board_to_tensor(x).bool()))
            board.push(node.move)
(ROOT / "data/study_book.json").write_text(json.dumps(book))
torch.save(dict(before=torch.stack([r.pop("before") for r in rows]), meta=rows), ROOT / "data/study.pt")
print(f"board direction matches the known side in {agree}/{total} games; {games} games, {len(rows)} exam positions")
