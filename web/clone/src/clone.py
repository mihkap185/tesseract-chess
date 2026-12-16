"""The finished clone: opening book, then the tuned networks, then the mistake correction."""
import random
import book as bookmod
from core import *
from maia4all.chess_utils import board_to_tensor
from mistakes import Engine, win
from prepare import mirror


class Clone:
    def __init__(self, speed="rapid", engine=True, use_book=True):
        c = torch.load(ROOT / "results/clone.pt", weights_only=True)[speed]
        self.c = c
        self.enr = load_enrichment(ROOT / "models/enrichment.pt", DEVICE).backbone
        self.base, self.rapid = (load_maia2(ROOT / f"models/{n}.pt", DEVICE) for n in ("maia2", "rapid_model"))
        self.book = bookmod.load() if use_book else None
        self.engine = Engine() if engine else None

    @torch.no_grad()
    def network(self, board, opp_elo=None):
        """{move: chance} from the networks alone."""
        c = self.c
        b, _ = mirror(board, next(iter(board.legal_moves)))
        x = board_to_tensor(b)[None].to(DEVICE)
        f = lambda net: net.chess_cnn(x).flatten(2)
        E = lambda net, elo: net.elo_embedding.weight[[map_to_category(elo)]]
        opp = opp_elo or c["elo"]
        lp = lambda net, me, o: F.log_softmax(move_logits(net, f(net), me, o), -1).cpu()
        mine, rme = c["me"][None].to(DEVICE), c["rapid_me"][None].to(DEVICE)
        generic = mix(lp(self.base, E(self.base, c["elo"]), E(self.base, opp)),
                      lp(self.rapid, E(self.rapid, c["elo"]), E(self.rapid, opp)), 0.5)
        out = mix(mix(generic, lp(self.rapid, rme, E(self.rapid, opp)), 0.5), lp(self.enr, mine, mine), c["share"])
        p = legal_only(out, legal_move_mask(b, VOCAB)[None]).exp()[0]
        return {m: p[VOCAB[mirror(board, m)[1].uci()]].item() for m in board.legal_moves}

    def moves(self, board, opp_elo=None):
        """({move: chance}, where it came from). These are the numbers behind "what would Mihir play?"."""
        if self.book and (o := self.book.options(board)):
            return {chess.Move.from_uci(m): p for m, p in o.items()}, "his own games"
        p = {m: x for m, x in self.network(board, opp_elo).items() if x > 0.01}
        if self.engine:
            v = {}
            for m in p:
                b = board.copy(stack=False); b.push(m); v[m] = win(-self.engine.cp(b))
            best = max(v.values())
            p = {m: x * math.exp(-self.c["care"] * (best - v[m])) for m, x in p.items()}
        t = sum(p.values())
        return dict(sorted(((m, x / t) for m, x in p.items()), key=lambda kv: -kv[1])), "network"

    def play(self, board, opp_elo=None, rng=random):
        p, _ = self.moves(board, opp_elo)
        return rng.choices(list(p), list(p.values()))[0]
