"""Pack the website version of the clone: two networks (rapid + enriched), weights rounded to 8 bits.

Writes web/rapid.bin, web/enriched.bin, web/clone.json (move list, settings, opening book without any names).
File layout (read by web/net.cpp): int32 number of floats, all floats, then all int8 weights, in network order.
"""
import json, pathlib
import book as bookmod
from core import *

OUT = ROOT / "web"; OUT.mkdir(exist_ok=True)
SHARE, TUNED, CARE = 0.25, 0.5, 0.035   # care refitted on tuning games, see check_web_recipe.py


def quantize(w):
    """One scale per output row; biggest weight in the row becomes 127."""
    flat = w.flatten(1); s = flat.abs().amax(1).clamp_min(1e-12) / 127
    return s, (flat / s[:, None]).round().clamp(-127, 127).to(torch.int8)


def fold(conv, bn):
    """Batch norm is a fixed scale and shift once training is over, so merge it into the weights."""
    k = bn.weight / (bn.running_var + bn.eps).sqrt()
    return conv.weight * k[:, None, None, None], bn.bias - bn.running_mean * k


@torch.no_grad()
def pack(net, people, path):
    net = net.cpu().eval(); F_, I_ = [], []
    num = lambda *t: F_.extend(x.detach().float().flatten() for x in t)
    def mat(w, b=None):
        s, q = quantize(w); num(s); I_.append(q.flatten())
        if b is not None: num(b)
    ln = lambda m: num(m.weight, m.bias)
    lin = lambda m: mat(m.weight, m.bias)
    c = net.chess_cnn
    mat(*fold(c.conv1, c.bn1))
    for b in c.layers: mat(*fold(b.conv1, b.bn1)); mat(*fold(b.conv2, b.bn2))
    mat(*fold(c.conv_last, c.bn_last))
    lin(net.to_patch_embedding[0]); ln(net.to_patch_embedding[1]); num(net.pos_embedding)
    for at, ff in net.transformer.elo_layers:
        ln(at.norm); lin(at.to_qkv); lin(at.elo_query); lin(at.to_out[0])
        ln(ff.net[0]); lin(ff.net[1]); lin(ff.net[4])
    ln(net.transformer.norm); ln(net.last_ln); lin(net.fc_1)
    for p in people: num(p)
    f, i = torch.cat(F_), torch.cat(I_)
    path.write_bytes(np.int32(len(f)).tobytes() + f.numpy().tobytes() + i.numpy().tobytes())
    print(path.name, f"{path.stat().st_size/2**20:.1f} MiB, {len(f)} floats, {len(i)} int8")


def round_net(net):
    """The same rounding applied inside PyTorch, to score it on real games."""
    with torch.no_grad():
        for m in net.modules():
            if isinstance(m, (torch.nn.Linear, torch.nn.Conv2d)):
                s, q = quantize(m.weight); m.weight.copy_((q * s[:, None]).view_as(m.weight))
    return net


if __name__ == "__main__":
    c = torch.load(ROOT / "results/clone.pt", weights_only=True)["rapid"]
    rnet = load_maia2(ROOT / "models/rapid_model.pt"); enr = load_enrichment(ROOT / "models/enrichment.pt").backbone
    gen = rnet.elo_embedding.weight[map_to_category(c["elo"])].detach()
    pack(rnet, [torch.cat((gen, gen)), torch.cat((c["rapid_me"], gen))], OUT / "rapid.bin")
    pack(enr, [torch.cat((c["me"], c["me"]))], OUT / "enriched.bin")
    b = bookmod.load(); out = {}
    for (color, key), n in b.times.items():
        if n < bookmod.MIN_TIMES: continue
        k = " ".join(key.split()[:3]); t = sum(b.moves[color, key].values())
        if color != key.split()[1]: raise SystemExit("colour mismatch")
        if k in out: print("same position twice, en passant differs:", k)
        out[k] = {m: round(w / t, 4) for m, w in b.moves[color, key].most_common()}
    json.dump(dict(elo=c["elo"], share=SHARE, earlyShare=0.5, homeNeeds=8, tuned=TUNED, care=CARE, bytes={n: (OUT / f"{n}.bin").stat().st_size for n in ("rapid", "enriched")}, vocab=list(VOCAB), book=out), open(OUT / "clone.json", "w"), separators=(",", ":"))
    print("book positions:", len(out), (OUT / "clone.json").stat().st_size)
