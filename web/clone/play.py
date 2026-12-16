"""Play the clone in the terminal:  .venv/bin/python play.py [rapid|blitz] [white|black]
Type moves like Nf3 or g1f3. Also: ideas (what would Mihir play here?), undo, quit."""
import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).parent / "src"))
import chess, chess.pgn
from clone import Clone

speed = "blitz" if "blitz" in sys.argv else "rapid"
you = chess.BLACK if "black" in sys.argv else chess.WHITE
print(f"Loading the {speed} clone..."); bot, b = Clone(speed), chess.Board()
show = lambda: print("\n" + b.unicode(invert_color=True, borders=False, empty_square="·", orientation=you) + "\n")
show()
while not b.is_game_over(claim_draw=True):
    if b.turn != you:
        m = bot.play(b); print(f"Clone plays {b.san(m)}"); b.push(m); show(); continue
    try: s = input("Your move: ").strip()
    except EOFError: break
    if s == "quit": break
    if s == "undo":
        if len(b.move_stack) >= 2: b.pop(); b.pop()
        show(); continue
    if s == "ideas":
        p, src = bot.moves(b); print("  Mihir would play:", ", ".join(f"{b.san(m)} {x:.0%}" for m, x in list(p.items())[:4]), f"({src})"); continue
    try: m = b.parse_san(s)
    except ValueError:
        try: m = chess.Move.from_uci(s)
        except ValueError: m = None
        if m not in b.legal_moves: print("  Can't play that."); continue
    b.push(m)
print("Result:", b.result(claim_draw=True)); print(chess.pgn.Game.from_board(b).mainline_moves())
