// Native copy of web/net.cpp for the downloadable Mihir bot: same network, same order of arithmetic,
// plain C++ instead of WebAssembly SIMD (the compiler vectorises it). Keep the two files in step.
// Runs one Maia-2 style network (one thread).
// Weights stay as 8-bit numbers in memory and are unpacked one row at a time, so a 21-million-weight
// network needs about 21 MB. Layout of the weight file: see src/export_web.py.
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>

static const int CH = 256, SQ = 64, TOK = 8, DIM = 1024, HEADS = 16, HD = 64, MOVES = 1880;
static const float* F;   // next float to read
static const int8_t* Q;  // next int8 to read
static const float* num(int n) { const float* p = F; F += n; return p; }

static float dot(const float* a, const float* b, int n) {   // n is a multiple of 4
    float s[16] = {0}; int i = 0;   // s[4*r + lane]: register r, lane `lane`, as in the web build
    for (; i + 16 <= n; i += 16)
        for (int j = 0; j < 16; j++) s[j] = s[j] + a[i + j] * b[i + j];
    float l[4];
    for (int k = 0; k < 4; k++) l[k] = (s[k] + s[4 + k]) + (s[8 + k] + s[12 + k]);
    float out = l[0] + l[1] + l[2] + l[3];
    for (; i < n; i++) out += a[i] * b[i];
    return out;
}

// out[k][row] = W[row] . in[k] + bias, for k inputs of length `cols`
static void matmul(const float* in, int k, int cols, int rows, bool bias, float* out) {
    static float w[CH * 9];
    const float* scale = num(rows); const float* b = bias ? num(rows) : nullptr;
    for (int r = 0; r < rows; r++, Q += cols) {
        int c = 0;
        for (; c < cols; c++) w[c] = Q[c] * scale[r];
        for (int i = 0; i < k; i++) out[i * rows + r] = dot(w, in + i * cols, cols) + (b ? b[r] : 0);
    }
}

// 3x3 convolution on the 8x8 board. Boards are stored square by square: x[square][channel].
static void conv(const float* x, int cin, int cout, float* out) {
    static float p[SQ * CH * 9];
    for (int r = 0; r < 8; r++) for (int f = 0; f < 8; f++) for (int c = 0; c < cin; c++)
        for (int dr = 0; dr < 3; dr++) for (int df = 0; df < 3; df++) {
            int rr = r + dr - 1, ff = f + df - 1;
            p[((r * 8 + f) * cin + c) * 9 + dr * 3 + df] = (rr < 0 || rr > 7 || ff < 0 || ff > 7) ? 0 : x[(rr * 8 + ff) * cin + c];
        }
    matmul(p, SQ, cin * 9, cout, true, out);
}
static void relu(float* x, int n) { for (int i = 0; i < n; i++) if (x[i] < 0) x[i] = 0; }
static void layernorm(const float* x, int k, float* out) {
    const float* w = num(DIM); const float* b = num(DIM);
    for (int i = 0; i < k; i++, x += DIM, out += DIM) {
        double m = 0, v = 0;
        for (int j = 0; j < DIM; j++) m += x[j];
        m /= DIM;
        for (int j = 0; j < DIM; j++) v += (x[j] - m) * (x[j] - m);
        float s = 1 / std::sqrt(v / DIM + 1e-5);
        for (int j = 0; j < DIM; j++) out[j] = (x[j] - (float)m) * s * w[j] + b[j];
    }
}

// Second half: who is playing (256 numbers) goes in here.
static void transformer(const float* tokens, const float* who, float* logits) {
    static float x[TOK * DIM], n[TOK * DIM], h[TOK * DIM], qkv[TOK * 3 * DIM], eq[DIM];
    memcpy(x, tokens, sizeof x);
    for (int layer = 0; layer < 2; layer++) {
        layernorm(x, TOK, n);
        matmul(n, TOK, DIM, 3 * DIM, false, qkv);
        matmul(who, 1, 256, DIM, false, eq);
        for (int t = 0; t < TOK; t++) for (int j = 0; j < DIM; j++) qkv[t * 3 * DIM + j] += eq[j];
        memset(h, 0, sizeof h);
        for (int hd = 0; hd < HEADS; hd++) for (int t = 0; t < TOK; t++) {
            float a[TOK], mx = -1e30f, sum = 0;
            for (int u = 0; u < TOK; u++) { a[u] = dot(qkv + t * 3 * DIM + hd * HD, qkv + u * 3 * DIM + DIM + hd * HD, HD) / 8; if (a[u] > mx) mx = a[u]; }
            for (int u = 0; u < TOK; u++) sum += a[u] = std::exp(a[u] - mx);
            for (int u = 0; u < TOK; u++) for (int j = 0; j < HD; j++) h[t * DIM + hd * HD + j] += a[u] / sum * qkv[u * 3 * DIM + 2 * DIM + hd * HD + j];
        }
        matmul(h, TOK, DIM, DIM, true, n);
        for (int i = 0; i < TOK * DIM; i++) x[i] += n[i];
        layernorm(x, TOK, n);
        matmul(n, TOK, DIM, DIM, true, h);
        for (int i = 0; i < TOK * DIM; i++) h[i] = 0.5f * h[i] * (1 + std::erf(h[i] * 0.70710678f));   // GELU
        matmul(h, TOK, DIM, DIM, true, n);
        for (int i = 0; i < TOK * DIM; i++) x[i] += n[i];
    }
    layernorm(x, TOK, n);
    for (int j = 0; j < DIM; j++) { float s = 0; for (int t = 0; t < TOK; t++) s += n[t * DIM + j]; h[j] = s / TOK; }
    layernorm(h, 1, n);
    matmul(n, 1, DIM, MOVES, true, logits);
}

extern "C" {
// file: the weight file. board: 64 squares x 18 planes. who: `people` blocks of 256 numbers are at the end of
// the floats; one row of 1,880 move scores comes out for each.
void net_run(const uint8_t* file, const float* board, int people, float* logits) {
    static float x[SQ * CH], y[SQ * CH], z[SQ * CH], img[SQ * TOK], tok[TOK * SQ], e[TOK * DIM], t[TOK * DIM];
    int nf; memcpy(&nf, file, 4);
    F = (const float*)(file + 4); const float* who = F + nf - 256 * people; Q = (const int8_t*)(F + nf);
    conv(board, 18, CH, x); relu(x, SQ * CH);
    for (int i = 0; i < 5; i++) {
        conv(x, CH, CH, y); relu(y, SQ * CH);
        conv(y, CH, CH, z);
        for (int j = 0; j < SQ * CH; j++) x[j] += z[j];
        relu(x, SQ * CH);
    }
    conv(x, CH, TOK, img);
    for (int s = 0; s < SQ; s++) for (int c = 0; c < TOK; c++) tok[c * SQ + s] = img[s * TOK + c];
    matmul(tok, TOK, SQ, DIM, true, e); layernorm(e, TOK, t);
    const float* pos = num(TOK * DIM);
    for (int i = 0; i < TOK * DIM; i++) t[i] += pos[i];
    const float* f0 = F; const int8_t* q0 = Q;
    for (int p = 0; p < people; p++) { F = f0; Q = q0; transformer(t, who + 256 * p, logits + MOVES * p); }
}
}
