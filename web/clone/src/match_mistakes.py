"""Make the clone's mistakes match Mihir's.

Finding: at randomness 1.0 the clone is as predictable as he is, but expects ~50% more blunders.
Lowering randomness fixes blunders but makes it robotic. Instead, Tesseract scores each candidate
move and bad ones get less likely:  chance  ->  chance * exp(-care * win% thrown away)
`care` is fitted on tuning games and confirmed on exam games.
"""
from mistakes import *
from train import *


def damp(r, care):
    p = np.array([x[0] for x in r["bot"]]); l = np.array([x[1] for x in r["bot"]])
    q = p * np.exp(-care * l)
    return q / q.sum(), l


def summary(res, care, his_p):
    """loss per move, blunder rate, and how well the damped odds still predict his real moves."""
    loss, blun, nll = [], [], []
    for r, hp in zip(res, his_p):
        q, l = damp(r, care); loss.append(q @ l); blun.append(q @ (l >= 15))
        if hp > 0.01:
            z = (np.array([x[0] for x in r["bot"]]) * np.exp(-care * l)).sum()
            nll.append(-np.log(hp * np.exp(-care * r["his"]) / z))
    return np.mean(loss), np.mean(blun), np.mean(nll)


if __name__ == "__main__":
    d = load_positions(); f = torch.load(ROOT / "data/features.pt"); recipe = json.load(open(ROOT / "results/recipe.json"))
    enr = load_enrichment(ROOT / "models/enrichment.pt"); rnet = load_maia2(ROOT / "models/rapid_model.pt"); Er = rnet.elo_embedding.weight.detach().clone()
    G = mix(torch.load(ROOT / "data/generic_logp.pt"), torch.load(ROOT / "data/generic_rapid_logp.pt"), 0.5)
    G = mix(G, predict(rnet, f["rapid"], torch.load(ROOT / "data/me_direct_rapid-net_both.pt")["me"], Er[d["opp"]]), 0.5)
    out = {}
    for sp, c in recipe.items():
        P = predict(enr.backbone, f["enriched"], torch.load(ROOT / f"data/me_{c['personal']}.pt")["me"])
        assert c["rest"] != "generic"
        p = legal_only(mix(G, P, c["share"]), d["legal"]).exp()
        def get(s):
            v = rows(d, [sp], [s]); y = d["label"][v]
            return analyse([d["meta"][i]["fen"] for i in v], y, p[v]), p[v].gather(1, y[:, None])[:, 0].numpy()
        val, test = get("val"), get("test")
        his = np.mean([r["his"] for r in val[0]])
        care = min(np.arange(0, 0.1, 0.0025), key=lambda b: abs(summary(val[0], b, val[1])[0] - his))
        print(f"\n{sp}: care = {care:.4f}")
        for name, (res, hp) in dict(tuning=val, exam=test).items():
            h = np.array([r["his"] for r in res])
            print(f"  {name:6} Mihir       loses {h.mean():.2f} win%/move, blunders {(h>=15).mean():.1%}")
            for tag, b in (("before", 0), ("after", care)):
                l, bl, n = summary(res, b, hp)
                print(f"         clone {tag:6} loses {l:.2f} win%/move, blunders {bl:.1%}, nll {n:.4f}")
        l, bl, _ = summary(test[0], care, test[1]); h = np.array([r["his"] for r in test[0]])
        out[sp] = dict(care=float(care), exam_his_blunders=float((h >= 15).mean()), exam_clone_blunders=float(bl), exam_before=float(summary(test[0], 0, test[1])[1]))
    json.dump(out, open(ROOT / "results/mistakes.json", "w"), indent=1)
