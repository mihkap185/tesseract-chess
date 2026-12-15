// Tesseract NNUE trainer: (768 -> N) x 2 -> 1 x 8 output buckets, SCReLU, Adam.
// usage: train <out.nnue> <epochs> <lr> <wdl_lambda> <threads> data1.bin [data2.bin ...]
// Data: 32-byte PackedPos records (see src/datagen.h).
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <string>
#include <thread>
#include <vector>

#ifndef HIDDEN
#define HIDDEN 512
#endif
constexpr int N = HIDDEN;
constexpr int IN = 768;
#ifndef KBUCKETS
#define KBUCKETS 1
#endif
constexpr int KB = KBUCKETS;  // must match the engine's king_key() in src/nnue.h
constexpr int BUCKETS = 8;
constexpr int QA = 255, QB = 64;
constexpr float SCALE = 400.0f;

struct PackedPos {
    uint64_t occ;
    uint8_t pcs[16];
    int16_t score;
    uint8_t result;
    uint8_t stm;
    uint8_t ksq[2];
    uint8_t pad[2];
};
static_assert(sizeof(PackedPos) == 32);

struct Net {
    std::vector<float> w1, b1, w2, b2;  // w1[IN][N], b1[N], w2[BUCKETS][2N], b2[BUCKETS]
    Net() : w1(size_t(KB) * IN * N), b1(N), w2(BUCKETS * 2 * N), b2(BUCKETS) {}
    void zero() {
        std::fill(w1.begin(), w1.end(), 0.f); std::fill(b1.begin(), b1.end(), 0.f);
        std::fill(w2.begin(), w2.end(), 0.f); std::fill(b2.begin(), b2.end(), 0.f);
    }
};

static inline int bucket_of(uint64_t occ) { return std::min((__builtin_popcountll(occ) - 2) / 4, BUCKETS - 1); }

static inline int king_key(int persp, int ksq) {
    if (KB == 1) return 0;
    int rel = persp == 0 ? ksq : ksq ^ 56;
    int file = rel & 7, rank = rel >> 3;
    bool mirror = file >= 4;
    int f = mirror ? 7 - file : file;
    int bucket = rank == 0 ? (f <= 1 ? 0 : 1) : (rank <= 2 ? 2 : 3);
    return bucket * 2 + mirror;
}
static inline int feat(int persp, int color, int type, int sq, int ksq) {
    int key = king_key(persp, ksq);
    int rel = persp == 0 ? sq : sq ^ 56;
    if (key & 1) rel ^= 7;
    return (key >> 1) * 768 + (color == persp ? 0 : 384) + type * 64 + rel;
}

// features from both perspectives; returns count
static int features(const PackedPos& p, int* fw, int* fb) {
    uint64_t b = p.occ;
    int i = 0;
    while (b) {
        int sq = __builtin_ctzll(b);
        b &= b - 1;
        int pc = (p.pcs[i / 2] >> (4 * (i & 1))) & 15;
        int color = pc / 6, type = pc % 6;
        fw[i] = feat(0, color, type, sq, p.ksq[0]);
        fb[i] = feat(1, color, type, sq, p.ksq[1]);
        i++;
    }
    return i;
}

static inline float screlu(float x) { x = std::clamp(x, 0.f, 1.f); return x * x; }
static inline float sigmoid(float x) { return 1.f / (1.f + std::exp(-x)); }

struct Grad {
    Net g;
    double loss = 0;
    std::vector<float> accUs, accThem;
    Grad() : accUs(N), accThem(N) {}
};

// forward + backward for one position. returns loss
static float step(const Net& net, const PackedPos& p, float lambda, Grad& G, bool backward) {
    int fw[32], fb[32];
    int n = features(p, fw, fb);
    const int* fu = p.stm == 0 ? fw : fb;
    const int* ft = p.stm == 0 ? fb : fw;
    float* au = G.accUs.data();
    float* at = G.accThem.data();
    std::memcpy(au, net.b1.data(), N * sizeof(float));
    std::memcpy(at, net.b1.data(), N * sizeof(float));
    for (int i = 0; i < n; i++) {
        const float* wu = &net.w1[size_t(fu[i]) * N];
        const float* wt = &net.w1[size_t(ft[i]) * N];
        for (int j = 0; j < N; j++) { au[j] += wu[j]; at[j] += wt[j]; }
    }
    int bk = bucket_of(p.occ);
    const float* w2 = &net.w2[size_t(bk) * 2 * N];
    float out = net.b2[bk];
    for (int j = 0; j < N; j++) out += screlu(au[j]) * w2[j] + screlu(at[j]) * w2[N + j];

    float score = p.stm == 0 ? p.score : -p.score;
    float result = p.stm == 0 ? p.result * 0.5f : 1.f - p.result * 0.5f;
    float target = lambda * result + (1 - lambda) * sigmoid(score / SCALE);
    float pr = sigmoid(out);
    float err = pr - target;
    float loss = err * err;
    if (!backward) return loss;

    float dout = 2 * err * pr * (1 - pr);
    float* g2 = &G.g.w2[size_t(bk) * 2 * N];
    G.g.b2[bk] += dout;
    // reuse accumulators as gradient buffers
    for (int j = 0; j < N; j++) {
        float u = au[j], t = at[j];
        g2[j] += dout * screlu(u);
        g2[N + j] += dout * screlu(t);
        au[j] = (u > 0 && u < 1) ? dout * w2[j] * 2 * u : 0.f;
        at[j] = (t > 0 && t < 1) ? dout * w2[N + j] * 2 * t : 0.f;
    }
    float* gb1 = G.g.b1.data();
    for (int j = 0; j < N; j++) gb1[j] += au[j] + at[j];
    for (int i = 0; i < n; i++) {
        float* gu = &G.g.w1[size_t(fu[i]) * N];
        float* gt = &G.g.w1[size_t(ft[i]) * N];
        for (int j = 0; j < N; j++) { gu[j] += au[j]; gt[j] += at[j]; }
    }
    return loss;
}

struct Adam {
    std::vector<float> m, v;
    void init(size_t n) { m.assign(n, 0.f); v.assign(n, 0.f); }
    void update(std::vector<float>& w, const std::vector<float>& g, float lr, float scale, float clip, int t0, int t1) {
        const float b1 = 0.9f, b2 = 0.999f, eps = 1e-8f;
        for (int i = t0; i < t1; i++) {
            float gi = g[i] * scale;
            m[i] = b1 * m[i] + (1 - b1) * gi;
            v[i] = b2 * v[i] + (1 - b2) * gi * gi;
            w[i] -= lr * m[i] / (std::sqrt(v[i]) + eps);
            w[i] = std::clamp(w[i], -clip, clip);
        }
    }
};

static void save(const Net& net, const char* path) {
    FILE* f = fopen(path, "wb");
    const char magic[8] = {'K', 'S', 'T', 'R', 'N', 'N', 'U', KB > 1 ? '2' : '1'};
    fwrite(magic, 1, 8, f);
    int32_t hdr[4] = {N, BUCKETS, KB, 0};
    fwrite(hdr, 4, KB > 1 ? 4 : 2, f);
    auto q = [&](const std::vector<float>& v, float s) {
        std::vector<int16_t> o(v.size());
        for (size_t i = 0; i < v.size(); i++) o[i] = int16_t(std::lround(std::clamp(v[i] * s, -32767.f, 32767.f)));
        fwrite(o.data(), 2, o.size(), f);
    };
    q(net.w1, QA);
    q(net.b1, QA);
    q(net.w2, QB);
    q(net.b2, float(QA * QB));
    fclose(f);
}

int main(int argc, char** argv) {
    if (argc < 7) {
        fprintf(stderr, "usage: train out.nnue epochs lr lambda threads data.bin...\n");
        return 1;
    }
    const char* out = argv[1];
    int epochs = atoi(argv[2]);
    float lr0 = atof(argv[3]);
    float lambda = atof(argv[4]);
    int T = atoi(argv[5]);

    std::vector<PackedPos> data;
    for (int i = 6; i < argc; i++) {
        FILE* f = fopen(argv[i], "rb");
        if (!f) { fprintf(stderr, "cannot open %s\n", argv[i]); return 1; }
        fseek(f, 0, SEEK_END);
        size_t n = ftell(f) / sizeof(PackedPos);
        fseek(f, 0, SEEK_SET);
        size_t old = data.size();
        data.resize(old + n);
        n = fread(data.data() + old, sizeof(PackedPos), n, f);
        data.resize(old + n);
        fclose(f);
    }
    std::mt19937_64 rng(42);
    std::shuffle(data.begin(), data.end(), rng);
    size_t nval = std::min<size_t>(data.size() / 100, 200000);
    std::vector<PackedPos> val(data.end() - nval, data.end());
    data.resize(data.size() - nval);
    fprintf(stderr, "train %zu, val %zu positions, N=%d\n", data.size(), val.size(), N);

    Net net;
    // init: He-ish uniform for w1, small w2
    std::normal_distribution<float> nd1(0.f, std::sqrt(2.f / 32.f) * 0.5f);
    for (auto& w : net.w1) w = nd1(rng);
    std::uniform_real_distribution<float> u2(-1.f / std::sqrt(float(N)), 1.f / std::sqrt(float(N)));
    for (auto& w : net.w2) w = u2(rng);
    Adam a1, ab1, a2, ab2;
    a1.init(net.w1.size()); ab1.init(net.b1.size()); a2.init(net.w2.size()); ab2.init(net.b2.size());

    std::vector<Grad> grads(T);
    const int B = 16384;
    size_t batchesPerEpoch = data.size() / B;
    size_t totalBatches = batchesPerEpoch * epochs, batchNo = 0;
    const float clip1 = 32767.f / QA / 32.f * 0.98f;  // keeps int16 accumulators safe
    const float clip2 = 127.f / QB;

    auto evalVal = [&]() {
        std::vector<double> ls(T, 0);
        std::vector<std::thread> ts;
        for (int t = 0; t < T; t++)
            ts.emplace_back([&, t] {
                Grad g;
                for (size_t i = t; i < val.size(); i += T) ls[t] += step(net, val[i], lambda, g, false);
            });
        for (auto& t : ts) t.join();
        double s = 0;
        for (double x : ls) s += x;
        return s / val.size();
    };

    auto t0 = std::chrono::steady_clock::now();
    for (int ep = 0; ep < epochs; ep++) {
        std::shuffle(data.begin(), data.end(), rng);
        double epLoss = 0;
        for (size_t b = 0; b < batchesPerEpoch; b++, batchNo++) {
            float progress = float(batchNo) / totalBatches;
            float lr = lr0 * (0.02f + 0.98f * 0.5f * (1 + std::cos(3.14159265f * progress)));
            std::vector<std::thread> ts;
            for (int t = 0; t < T; t++)
                ts.emplace_back([&, t] {
                    Grad& g = grads[t];
                    g.g.zero();
                    g.loss = 0;
                    for (size_t i = b * B + t; i < (b + 1) * B; i += T) g.loss += step(net, data[i], lambda, g, true);
                });
            for (auto& t : ts) t.join();
            // reduce into grads[0]
            {
                std::vector<std::thread> rs;
                auto red = [&](std::vector<float> Net::*field) {
                    size_t sz = (grads[0].g.*field).size();
                    int parts = T;
                    for (int p = 0; p < parts; p++)
                        rs.emplace_back([&, p, sz, field] {
                            size_t lo = sz * p / parts, hi = sz * (p + 1) / parts;
                            for (int t = 1; t < T; t++) {
                                float* dst = (grads[0].g.*field).data();
                                const float* src = (grads[t].g.*field).data();
                                for (size_t i = lo; i < hi; i++) dst[i] += src[i];
                            }
                        });
                };
                red(&Net::w1);
                for (auto& t : rs) t.join();
                rs.clear();
                red(&Net::b1); red(&Net::w2); red(&Net::b2);
                for (auto& t : rs) t.join();
            }
            for (int t = 0; t < T; t++) epLoss += grads[t].loss;
            float scale = 1.f / B;
            // parallel Adam on w1
            {
                std::vector<std::thread> us;
                int sz = net.w1.size();
                for (int p = 0; p < T; p++)
                    us.emplace_back([&, p] { a1.update(net.w1, grads[0].g.w1, lr, scale, clip1, int(int64_t(sz) * p / T), int(int64_t(sz) * (p + 1) / T)); });
                for (auto& t : us) t.join();
            }
            ab1.update(net.b1, grads[0].g.b1, lr, scale, clip1 * 8, 0, net.b1.size());
            a2.update(net.w2, grads[0].g.w2, lr, scale, clip2, 0, net.w2.size());
            ab2.update(net.b2, grads[0].g.b2, lr, scale, 100.f, 0, net.b2.size());
            if (b % 200 == 0 && b) {
                double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
                fprintf(stderr, "  epoch %d batch %zu/%zu loss %.6f lr %.6f  %.0f pos/s\n", ep + 1, b, batchesPerEpoch,
                        epLoss / ((b + 1) * double(B)), lr, (batchNo + 1) * double(B) / s);
            }
        }
        double v = evalVal();
        double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
        fprintf(stderr, "epoch %d: train loss %.6f  val loss %.6f  (%.0fs)\n", ep + 1, epLoss / (batchesPerEpoch * double(B)), v, s);
        save(net, out);
    }
    fprintf(stderr, "saved %s\n", out);
    return 0;
}
