#pragma once
#include "position.h"
#include <string>

// 32-byte training record
struct PackedPos {
    uint64_t occ;
    uint8_t pcs[16];   // piece codes (0..11), 4 bits each, in LSB-first order of occ
    int16_t score;     // search score, White's view
    uint8_t result;    // 0 = black win, 1 = draw, 2 = white win
    uint8_t stm;
    uint8_t ksq[2];
    uint8_t pad[2];
    static PackedPos pack(const Position& pos, int whiteScore, int result);
};
static_assert(sizeof(PackedPos) == 32);

namespace Datagen {
void run(const std::string& path, int64_t target, int threads, uint64_t nodes, uint64_t seed);
}
