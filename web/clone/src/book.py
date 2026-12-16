"""Stage 3a: opening book made only from Mihir's own moves."""
import collections, datetime as dt, json, pathlib, random

ROOT = pathlib.Path(__file__).resolve().parent.parent
MIN_TIMES = 3          # only trust positions he has reached at least this often
HALF_LIFE = 365        # a game counts half as much for every year of age
STUDY_WEIGHT = 3       # tournament games count extra


class Book:
    def __init__(self, rows, today):
        self.moves = collections.defaultdict(collections.Counter)
        self.times = collections.Counter()
        day = lambda s: dt.datetime.strptime(s[:10], "%Y.%m.%d")
        for r in rows:
            age = max(0, (day(today) - day(r["date"])).days)
            k = (r["color"], r["key"])
            self.moves[k][r["move"]] += 0.5 ** (age / HALF_LIFE) * r.get("weight", 1)
            self.times[k] += 1

    def options(self, board):
        """{move: chance} for this position, or {} if he hasn't been here often enough."""
        k = ("w" if board.turn else "b", " ".join(board.fen().split()[:4]))
        if self.times[k] < MIN_TIMES:
            return {}
        total = sum(self.moves[k].values())
        return {m: w / total for m, w in self.moves[k].most_common()}

    def pick(self, board, rng=random):
        o = self.options(board)
        return rng.choices(list(o), list(o.values()))[0] if o else None


def load(splits=("train", "val", "test"), study=True):
    rows = [r for r in json.loads((ROOT / "data/book.json").read_text()) if r["split"] in splits]
    today = max(r["date"] for r in rows)
    f = ROOT / "data/study_book.json"
    if study and f.exists():
        rows += [dict(r, weight=STUDY_WEIGHT) for r in json.loads(f.read_text())]
    return Book(rows, today)
