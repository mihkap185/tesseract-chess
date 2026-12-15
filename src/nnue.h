#pragma once
#include "types.h"
#include <algorithm>
#include <string>

class Position;

namespace NNUE {
#ifndef NNUE_HIDDEN
#define NNUE_HIDDEN 512
#endif
constexpr int N = NNUE_HIDDEN;
#ifndef NNUE_KB
#define NNUE_KB 1
#endif
constexpr int IN = 768;
constexpr int KB = NNUE_KB;   // king buckets (1 = none; 4 = layout below, with horizontal mirroring)
constexpr int BUCKETS = 8;
constexpr int QA = 255, QB = 64;
constexpr int SCALE = 400;

struct alignas(64) Accumulator {
    int16_t v[2][N];
};

bool enabled();
void set_enabled(bool on);
bool load(const std::string& path);   // from file
bool load_embedded();
int evaluate(const Position& pos);

void refresh(const Position& pos, Accumulator& acc);
void refresh_side(const Position& pos, Accumulator& acc, Color c);
// dst = src + add features - sub features; pos is the position AFTER the move (for king squares).
// A side whose king changed bucket/mirror is refreshed from scratch instead.
void update(const Position& pos, const Accumulator& src, Accumulator& dst, int nadd, const Piece* addP, const Square* addS,
            int nsub, const Piece* subP, const Square* subS);

// King bucket + mirror for one perspective, from that side's own king square.
inline int king_key(Color persp, Square ksq) {
    if (KB == 1) return 0;
    int rel = persp == WHITE ? int(ksq) : int(ksq) ^ 56;
    int file = rel & 7, rank = rel >> 3;
    bool mirror = file >= 4;
    int f = mirror ? 7 - file : file;
    int bucket = rank == 0 ? (f <= 1 ? 0 : 1) : (rank <= 2 ? 2 : 3);
    return bucket * 2 + mirror;
}

inline int feature(Color persp, Piece p, Square s, Square ksq) {
    Color c = color_of(p);
    PieceType t = type_of(p);
    int key = king_key(persp, ksq);
    int rel = persp == WHITE ? int(s) : int(s) ^ 56;
    if (key & 1) rel ^= 7;
    return (key >> 1) * 768 + (c == persp ? 0 : 384) + t * 64 + rel;
}
}  // namespace NNUE
