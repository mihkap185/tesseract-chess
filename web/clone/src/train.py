"""Stage 2: find the 128 numbers that make the bot play like Mihir.

The network stays frozen. Training only nudges one vector `me` so that the moves
Mihir really played become more likely.
"""
import json, sys, time
from core import *
from maia4all.personalization import initialize_personal_embeddings_from_prototypes
from maia4all.pmn import load_pmn


@torch.no_grad()
def lookalike_start(pmn, protos, before, after):
    """Which of 1,100 known players does this history look like? Start from the top 10's average."""
    n = len(before) // 400
    if n == 0:
        raise ValueError("need at least 400 positions")
    w = lambda t, k: t[k * 400:(k + 1) * 400].float().reshape(1, 400, 18, 8, 8).to(DEVICE)
    logits = torch.stack([pmn(w(before, k), w(after, k))[0].cpu() for k in range(n)]).mean(0)
    return initialize_personal_embeddings_from_prototypes(logits, protos.cpu()).embeddings[0]


def train(net, feats, label, start, weight=None, updates=200, lr=0.01, batch=512, anchor=0.0, seed=42, opp=None):
    """Adam on 128 numbers. `weight` makes some positions count more (e.g. recent games)."""
    torch.manual_seed(seed)
    net = net.to(DEVICE).eval().requires_grad_(False)
    feats, label = feats.to(DEVICE), label.to(DEVICE)
    start = start.to(DEVICE)
    me = start.clone().requires_grad_(True)
    opt = torch.optim.Adam([me], lr=lr)
    avg, tail = torch.zeros_like(start), 50   # small batches are noisy, so average the last 50 steps
    p = torch.ones(len(feats)) if weight is None else weight.float()
    for step in range(updates):
        pick = torch.multinomial(p, min(batch, len(feats)), replacement=weight is not None).to(DEVICE)
        e = me.expand(len(pick), -1)
        o = e if opp is None else opp[pick.to(opp.device)].to(DEVICE)   # opponent: same as me, or their own rating
        loss = F.cross_entropy(move_logits(net, feats[pick], e, o), label[pick])
        if anchor:
            loss = loss + anchor * (me - start).square().sum()
        opt.zero_grad(); loss.backward(); opt.step()
        if step >= updates - tail:
            avg += me.detach() / tail
    return avg.cpu()


def days_old(meta, idx):
    import datetime as dt
    t = np.array([dt.datetime.strptime(meta[i]["date"][:10], "%Y.%m.%d").toordinal() for i in idx])
    return torch.tensor(t.max() - t).float()


def rows(d, speeds, splits):
    return torch.tensor([i for i, r in enumerate(d["meta"]) if r["speed"] in speeds and r["split"] in splits])


if __name__ == "__main__":
    d = load_positions(); f = torch.load(ROOT / "data/features.pt")
    generic = torch.load(ROOT / "data/generic_logp.pt")
    enr = load_enrichment(ROOT / "models/enrichment.pt"); net = enr.backbone
    pmn = load_pmn(ROOT / "models/pmn.pt", DEVICE)
    games = np.array([r["game"] for r in d["meta"]])
    val = {sp: rows(d, [sp], ["val"]) for sp in ("rapid", "blitz")}
    hit0, nll0 = score(generic, d["legal"], d["label"])
    out = []
    for name, speeds in dict(rapid=["rapid"], blitz=["blitz"], both=["rapid", "blitz"]).items():
        tr = rows(d, speeds, ["train"])
        age = days_old(d["meta"], tr)
        for recency in ("all", "recent-heavy", "recent-only"):
            # recent-heavy: a game counts half as much for every year of age
            idx, w = tr, None
            if recency == "recent-heavy": w = 0.5 ** (age / 365)
            if recency == "recent-only": idx = tr[-4000:]
            if recency == "recent-only" and len(tr) < 4400: continue
            t = time.time()
            s = lookalike_start(pmn, enr.prototype_embeddings, d["before"][idx], d["after"][idx])
            me = train(net, f["enriched"][idx], d["label"][idx], s, w)
            took = time.time() - t
            for sp, v in val.items():
                lp0 = predict(net, f["enriched"][v], s); lp = predict(net, f["enriched"][v], me)
                for m in (0.0, 0.25, 0.5):
                    h, n = score(mix(lp, generic[v], m), d["legal"][v], d["label"][v])
                    out.append(dict(train=name, recency=recency, mix=m, val=sp, match=h.mean(), nll=n.mean(), d_nll=compare(nll0[v], n, games[v])))
                hs, ns = score(lp0, d["legal"][v], d["label"][v])
                out.append(dict(train=name, recency=recency, mix="start only", val=sp, match=hs.mean(), nll=ns.mean(), d_nll=compare(nll0[v], ns, games[v])))
            print(f"{name:6}{recency:13} {len(idx):6} positions, {took:.0f}s", flush=True)
            torch.save(dict(start=s, me=me), ROOT / f"data/me_{name}_{recency}.pt")
    for sp, v in val.items():
        print(f"\n== tuning games: {sp} (generic bot: match {hit0[v].mean():.2%}, nll {nll0[v].mean():.4f})")
        for o in sorted((o for o in out if o["val"] == sp), key=lambda o: o["nll"]):
            print(f"  {o['train']:6}{o['recency']:13} mix {str(o['mix']):10} match {o['match']:.2%} nll {o['nll']:.4f}  change {o['d_nll'][0]:+.4f} [{o['d_nll'][1]:+.4f},{o['d_nll'][2]:+.4f}]")
    json.dump(out, open(ROOT / "results/tuning.json", "w"), indent=1)
