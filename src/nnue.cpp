#include "nnue.h"
#include "position.h"
#include <cstdio>
#include <cstring>
#include <iostream>
#include <vector>
#if defined(__ARM_NEON)
#include <arm_neon.h>
#elif defined(__AVX2__) || defined(__SSE2__)
#include <immintrin.h>
#endif

#ifdef EMBED_NET
// Embed the default network into the binary (Mach-O symbols get a leading underscore)
#define STR2(x) #x
#define STR(x) STR2(x)
#if defined(__APPLE__)
#define EMBED_SECTION ".section __DATA,__const\n"
#define SYM(x) "_" #x
#else
#define EMBED_SECTION ".section .rodata\n"
#define SYM(x) #x
#endif
__asm__(EMBED_SECTION
        ".globl " SYM(gEmbeddedNet) "\n"
        ".p2align 6\n"
        SYM(gEmbeddedNet) ":\n"
        ".incbin \"" STR(EMBED_NET) "\"\n"
        ".globl " SYM(gEmbeddedNetEnd) "\n"
        SYM(gEmbeddedNetEnd) ":\n"
        ".byte 0\n"
        ".text\n");
extern "C" const unsigned char gEmbeddedNet[];
extern "C" const unsigned char gEmbeddedNetEnd[];
#endif

namespace NNUE {
namespace {
bool active = false;
alignas(64) int16_t W1[KB * IN][N];
alignas(64) int16_t B1[N];
alignas(64) int16_t W2[BUCKETS][2 * N];
int32_t B2[BUCKETS];

bool parse(const unsigned char* d, size_t len) {
    // v1 format: "KSTRNNU1" {N, BUCKETS}; v2 adds king buckets: "KSTRNNU2" {N, BUCKETS, KB, 0}
    const bool v2 = KB > 1;
    const size_t hdrBytes = v2 ? 16 : 8;
    size_t need = 8 + hdrBytes + 2 * (size_t(KB) * IN * N + N + BUCKETS * 2 * N + BUCKETS);
    if (len < need || std::memcmp(d, v2 ? "KSTRNNU2" : "KSTRNNU1", 8)) {
        std::cerr << "info string net format/size mismatch (engine expects N=" << N << " KB=" << KB << ")" << std::endl;
        return false;
    }
    int32_t hdr[4] = {0, 0, 1, 0};
    std::memcpy(hdr, d + 8, hdrBytes);
    if (hdr[0] != N || hdr[1] != BUCKETS || hdr[2] != KB) {
        std::cerr << "info string net has N=" << hdr[0] << " buckets=" << hdr[1] << " kb=" << hdr[2]
                  << ", engine expects " << N << "/" << BUCKETS << "/" << KB << std::endl;
        return false;
    }
    const unsigned char* p = d + 8 + hdrBytes;
    std::memcpy(W1, p, sizeof(W1)); p += sizeof(W1);
    std::memcpy(B1, p, sizeof(B1)); p += sizeof(B1);
    std::memcpy(W2, p, sizeof(W2)); p += sizeof(W2);
    for (int i = 0; i < BUCKETS; i++) { int16_t v; std::memcpy(&v, p, 2); p += 2; B2[i] = v; }
    return true;
}
}  // namespace

bool enabled() { return active; }
void set_enabled(bool on) { active = on; }

bool load(const std::string& path) {
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return false;
    std::vector<unsigned char> buf;
    unsigned char tmp[65536];
    size_t n;
    while ((n = fread(tmp, 1, sizeof(tmp), f)) > 0) buf.insert(buf.end(), tmp, tmp + n);
    fclose(f);
    bool ok = parse(buf.data(), buf.size());
    if (ok) active = true;
    return ok;
}

bool load_embedded() {
#ifdef EMBED_NET
    if (parse(gEmbeddedNet, size_t(gEmbeddedNetEnd - gEmbeddedNet))) { active = true; return true; }
#endif
    return false;
}

void refresh_side(const Position& pos, Accumulator& acc, Color c) {
    std::memcpy(acc.v[c], B1, sizeof(B1));
    const Square ksq = pos.king_sq(c);
    Bitboard b = pos.pieces();
    while (b) {
        Square s = pop_lsb(b);
        const int16_t* w = W1[feature(c, pos.piece_on(s), s, ksq)];
        for (int i = 0; i < N; i++) acc.v[c][i] += w[i];
    }
}

void refresh(const Position& pos, Accumulator& acc) {
    refresh_side(pos, acc, WHITE);
    refresh_side(pos, acc, BLACK);
}

void update(const Position& pos, const Accumulator& src, Accumulator& dst, int nadd, const Piece* addP, const Square* addS,
            int nsub, const Piece* subP, const Square* subS) {
    for (int c = 0; c < 2; c++) {
        const Square ksq = pos.king_sq(Color(c));
        if (KB > 1) {
            // did this side's king move to a different bucket/mirror? then rebuild this side from scratch
            bool rebuild = false;
            for (int i = 0; i < nsub; i++)
                if (subP[i] == make_piece(Color(c), KING) && king_key(Color(c), subS[i]) != king_key(Color(c), ksq)) rebuild = true;
            if (rebuild) { refresh_side(pos, dst, Color(c)); continue; }
        }
        const int16_t* a[2] = {nullptr, nullptr};
        const int16_t* s[2] = {nullptr, nullptr};
        for (int i = 0; i < nadd; i++) a[i] = W1[feature(Color(c), addP[i], addS[i], ksq)];
        for (int i = 0; i < nsub; i++) s[i] = W1[feature(Color(c), subP[i], subS[i], ksq)];
        const int16_t* in = src.v[c];
        int16_t* out = dst.v[c];
        if (nadd == 1 && nsub == 1) {
            for (int i = 0; i < N; i++) out[i] = in[i] + a[0][i] - s[0][i];
        } else if (nadd == 1 && nsub == 2) {
            for (int i = 0; i < N; i++) out[i] = in[i] + a[0][i] - s[0][i] - s[1][i];
        } else if (nadd == 2 && nsub == 2) {
            for (int i = 0; i < N; i++) out[i] = in[i] + a[0][i] + a[1][i] - s[0][i] - s[1][i];
        } else {
            for (int i = 0; i < N; i++) {
                int v = in[i];
                for (int k = 0; k < nadd; k++) v += a[k][i];
                for (int k = 0; k < nsub; k++) v -= s[k][i];
                out[i] = int16_t(v);
            }
        }
    }
}

static int32_t screlu_dot(const int16_t* acc, const int16_t* w) {
#if defined(__ARM_NEON)
    const int16x8_t zero = vdupq_n_s16(0), qa = vdupq_n_s16(QA);
    int32x4_t s0 = vdupq_n_s32(0), s1 = vdupq_n_s32(0);
    for (int i = 0; i < N; i += 8) {
        int16x8_t c = vminq_s16(vmaxq_s16(vld1q_s16(acc + i), zero), qa);
        int16x8_t cw = vmulq_s16(c, vld1q_s16(w + i));  // <= 255*127 fits int16
        s0 = vmlal_s16(s0, vget_low_s16(cw), vget_low_s16(c));
        s1 = vmlal_high_s16(s1, cw, c);
    }
    return vaddvq_s32(vaddq_s32(s0, s1));
#elif defined(__AVX2__)
    const __m256i zero = _mm256_setzero_si256(), qa = _mm256_set1_epi16(QA);
    __m256i s = _mm256_setzero_si256();
    for (int i = 0; i < N; i += 16) {
        __m256i c = _mm256_min_epi16(_mm256_max_epi16(_mm256_load_si256((const __m256i*)(acc + i)), zero), qa);
        __m256i cw = _mm256_mullo_epi16(c, _mm256_load_si256((const __m256i*)(w + i)));  // <= 255*127 fits int16
        s = _mm256_add_epi32(s, _mm256_madd_epi16(cw, c));
    }
    __m128i r = _mm_add_epi32(_mm256_castsi256_si128(s), _mm256_extracti128_si256(s, 1));
    r = _mm_add_epi32(r, _mm_shuffle_epi32(r, 0x4E));
    r = _mm_add_epi32(r, _mm_shuffle_epi32(r, 0xB1));
    return _mm_cvtsi128_si32(r);
#elif defined(__SSE2__)
    const __m128i zero = _mm_setzero_si128(), qa = _mm_set1_epi16(QA);
    __m128i s = _mm_setzero_si128();
    for (int i = 0; i < N; i += 8) {
        __m128i c = _mm_min_epi16(_mm_max_epi16(_mm_load_si128((const __m128i*)(acc + i)), zero), qa);
        __m128i cw = _mm_mullo_epi16(c, _mm_load_si128((const __m128i*)(w + i)));
        s = _mm_add_epi32(s, _mm_madd_epi16(cw, c));
    }
    s = _mm_add_epi32(s, _mm_shuffle_epi32(s, 0x4E));
    s = _mm_add_epi32(s, _mm_shuffle_epi32(s, 0xB1));
    return _mm_cvtsi128_si32(s);
#else
    int32_t s = 0;
    for (int i = 0; i < N; i++) {
        int c = std::clamp<int>(acc[i], 0, QA);
        s += c * c * w[i];
    }
    return s;
#endif
}

int evaluate(const Position& pos) {
    const Accumulator& acc = pos.accumulator();
    Color us = pos.side_to_move();
    int bucket = std::min((popcount(pos.pieces()) - 2) / 4, BUCKETS - 1);
    int32_t out = screlu_dot(acc.v[us], W2[bucket]) + screlu_dot(acc.v[~us], W2[bucket] + N);
    out = out / QA + B2[bucket];
    return out * SCALE / (QA * QB);
}
}  // namespace NNUE
