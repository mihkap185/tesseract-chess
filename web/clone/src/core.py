"""Shared pieces: load the published networks, score predictions, compare bots."""
import math, pathlib, sys
import chess, numpy as np, torch
import torch.nn.functional as F

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "vendor"))
from maia4all.checkpoints import load_enrichment, load_maia2
from maia4all.chess_utils import get_all_possible_moves, legal_move_mask, map_to_category

DEVICE = "mps" if torch.backends.mps.is_available() else "cpu"
VOCAB = {m: i for i, m in enumerate(get_all_possible_moves())}


def load_positions():
    d = torch.load(ROOT / "data/positions.pt", weights_only=True)
    d["legal"] = torch.stack([legal_move_mask(chess.Board(r["fen"]), VOCAB) for r in d["meta"]])
    d["label"] = torch.tensor([r["label"] for r in d["meta"]])
    d["elo"] = torch.tensor([map_to_category(r["elo"]) for r in d["meta"]])
    d["opp"] = torch.tensor([map_to_category(r["opp"]) for r in d["meta"]])
    return d


@torch.no_grad()
def features(net, boards, batch=512):
    """First half of the network (reads the board). It is frozen, so run it once and keep the result."""
    net = net.to(DEVICE).eval()
    return torch.cat([net.chess_cnn(boards[i:i + batch].float().to(DEVICE)).flatten(2).cpu()
                      for i in range(0, len(boards), batch)])


def move_logits(net, feats, me, opp):
    """Second half: mix in who is playing (128 numbers each) and score all 1,880 moves."""
    x = net.to_patch_embedding(feats) + net.pos_embedding
    x = net.last_ln(net.transformer(x, torch.cat((me, opp), 1)).mean(1))
    return net.fc_1(x)


@torch.no_grad()
def predict(net, feats, me, opp=None, batch=2048):
    """Raw log-probabilities. `me` is one 128-vector, or one row per position."""
    out = []; net = net.to(DEVICE).eval()
    opp = me if opp is None else opp
    for i in range(0, len(feats), batch):
        f = feats[i:i + batch].to(DEVICE)
        pick = lambda e: (e if e.ndim == 2 and len(e) == len(feats) else e.reshape(1, -1).expand(len(feats), -1))[i:i + batch].to(DEVICE)
        out.append(F.log_softmax(move_logits(net, f, pick(me), pick(opp)), -1).cpu())
    return torch.cat(out)


def mix(a, b, w):
    """Blend two bots: (1-w) of a plus w of b."""
    return a if w == 0 else torch.logaddexp(a + math.log1p(-w), b + math.log(w))


def legal_only(logp, legal):
    return F.log_softmax(logp.masked_fill(~legal, -math.inf), -1)


def score(logp, legal, label):
    """Per position: did the top move match (0/1), and how surprised was the bot (nll)."""
    lp = legal_only(logp, legal)
    return (lp.argmax(-1) == label).double().numpy(), -lp.gather(1, label[:, None])[:, 0].double().numpy()


def compare(a, b, games, n=4000, seed=0):
    """Difference b - a with a 95% range, resampling whole games (moves in one game aren't independent)."""
    rng = np.random.default_rng(seed)
    ids, inv = np.unique(games, return_inverse=True)
    diff, cnt = np.bincount(inv, b - a), np.bincount(inv)
    pick = rng.integers(0, len(ids), (n, len(ids)))
    s = diff[pick].sum(1) / cnt[pick].sum(1)
    return (b - a).mean(), *np.percentile(s, [2.5, 97.5])
