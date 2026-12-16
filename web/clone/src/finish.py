"""Retrain the winning recipes on ALL games (the exam is done) and save one small file for playing."""
from train import *

d = load_positions(); f = torch.load(ROOT / "data/features.pt")
recipe = json.load(open(ROOT / "results/recipe.json")); mist = json.load(open(ROOT / "results/mistakes.json"))
enr = load_enrichment(ROOT / "models/enrichment.pt"); rnet = load_maia2(ROOT / "models/rapid_model.pt"); Er = rnet.elo_embedding.weight.detach().cpu().clone()
pmn = load_pmn(ROOT / "models/pmn.pt", DEVICE); ALL = ["train", "val", "test"]
both = rows(d, ["rapid", "blitz"], ALL)
r_me = train(rnet, f["rapid"][both], d["label"][both], Er[d["elo"][both[-200:]].mode().values],
             0.5 ** (days_old(d["meta"], both) / 365), updates=120, opp=Er[d["opp"][both]])
out = {}
for sp, c in recipe.items():
    data, recency = c["personal"].rsplit("_", 1)
    idx = rows(d, ["rapid", "blitz"] if data == "both" else [data], ALL); w = None
    if recency == "recent-only": idx = idx[-4000:]
    if recency == "recent-heavy": w = 0.5 ** (days_old(d["meta"], idx) / 365)
    s = lookalike_start(pmn, enr.prototype_embeddings, d["before"][idx], d["after"][idx])
    me = train(enr.backbone, f["enriched"][idx], d["label"][idx], s, w)
    elo = [r["elo"] for r in d["meta"] if r["speed"] == sp][-1]
    out[sp] = dict(me=me, rapid_me=r_me, share=c["share"], rest=c["rest"], elo=elo, care=mist[sp]["care"])
    print(sp, "trained on", len(idx), "positions, rating", elo, "care", mist[sp]["care"])
torch.save(out, ROOT / "results/clone.pt")
