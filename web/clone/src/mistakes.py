"""Stage 3b: make the bot blunder as often as Mihir does.

Tesseract judges moves in positions Mihir really faced (tuning games only).
For each position we compare what his move threw away with what the bot's moves
would throw away on average, then pick the randomness where the two match.
"""
import concurrent.futures as cf, json, os, queue, subprocess
from core import *

ENGINE = os.path.expanduser("~/chess-engine/tesseract")
NODES = 20000


def win(cp):   # Lichess's formula: centipawns to winning chances in percent
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * max(-1500, min(1500, cp)))) - 1)


class Engine:
    def __init__(self):
        self.p = subprocess.Popen([ENGINE], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        self.say("uci", "uciok"); self.say("setoption name Hash value 16\nisready", "readyok")

    def say(self, cmd, until):
        self.p.stdin.write(cmd + "\n"); self.p.stdin.flush(); out = []
        while True:
            line = self.p.stdout.readline()
            if not line: raise RuntimeError("engine stopped")
            out.append(line)
            if line.startswith(until): return out

    def cp(self, board):
        """Score for the side to move."""
        if board.is_checkmate(): return -1500
        if board.is_game_over(): return 0
        cp = 0
        for line in self.say(f"position fen {board.fen()}\ngo nodes {NODES}", "bestmove"):
            w = line.split()
            if "score" in w:
                k = w.index("score"); v = int(w[k + 2])
                cp = v if w[k + 1] == "cp" else (1500 if v > 0 else -1500)
        return cp


def judge(fens_moves, workers=4):
    """{(fen, uci): winning chance after the move, for the player who made it}"""
    pool = queue.Queue(); [pool.put(Engine()) for _ in range(workers)]
    def one(fm):
        b = chess.Board(fm[0]); b.push_uci(fm[1]); e = pool.get()
        try: return fm, win(-e.cp(b))
        finally: pool.put(e)
    with cf.ThreadPoolExecutor(workers) as ex:
        out = dict(ex.map(one, fens_moves))
    while not pool.empty(): pool.get().p.kill()
    return out


def analyse(fens, labels, probs, floor=0.01, cache=ROOT / "data/judged.json"):
    """Win% thrown away by his move and by every move the bot might play."""
    names = list(VOCAB)
    known = {tuple(k.split("|")): v for k, v in json.loads(cache.read_text()).items()} if cache.exists() else {}
    want = {(f, names[m]) for f, l, p in zip(fens, labels, probs) for m in {int(l), *torch.where(p > floor)[0].tolist()}}
    new = sorted(want - known.keys())
    known |= judge(new)
    cache.write_text(json.dumps({"|".join(k): v for k, v in known.items()}))
    out = []
    for f, l, p in zip(fens, labels, probs):
        ms = torch.where(p > floor)[0].tolist()
        v = {m: known[f, names[m]] for m in {int(l), *ms}}
        best = max(v.values())      # best among the moves a human would consider
        out.append(dict(his=best - v[int(l)], bot=[(p[m].item(), best - v[m]) for m in ms]))
    return out


def rates(res, temp):
    """Average win% lost and blunder rate (15+ points lost) for him and the bot at this randomness."""
    his = np.array([r["his"] for r in res]); loss, blun = [], []
    for r in res:
        p = np.array([x[0] for x in r["bot"]]) ** (1 / temp); p /= p.sum()
        l = np.array([x[1] for x in r["bot"]])
        loss.append(p @ l); blun.append(p @ (l >= 15))
    return his.mean(), (his >= 15).mean(), np.mean(loss), np.mean(blun)
