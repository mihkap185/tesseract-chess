#pragma once
#include "types.h"
#include <cstddef>
#include <cstring>

enum Bound : uint8_t { BOUND_NONE = 0, BOUND_UPPER = 1, BOUND_LOWER = 2, BOUND_EXACT = 3 };

struct TTEntry {
    uint16_t key16;
    uint16_t move;
    int16_t score;
    int16_t eval;
    uint8_t depth;     // depth + 2 (0 = empty)
    uint8_t genBound;  // generation(5 bits) << 3 | pv(1) << 2 | bound(2)

    Bound bound() const { return Bound(genBound & 3); }
    bool is_pv() const { return genBound & 4; }
    int d() const { return int(depth) - 2; }
};
static_assert(sizeof(TTEntry) == 10);

struct TTCluster {
    TTEntry e[3];
    uint16_t pad;
};
static_assert(sizeof(TTCluster) == 32);

class TranspositionTable {
public:
    ~TranspositionTable();
    void resize(size_t mb);
    void clear();
    void new_search() { gen = (gen + 8) & 0xF8; }
    TTEntry* probe(Key key, bool& found) const;
    void store(TTEntry* e, Key key, int score, int eval, Bound b, int depth, Move m, bool pv);
    void prefetch(Key key) const { __builtin_prefetch(&table[index(key)]); }
    int hashfull() const;
    uint8_t gen = 0;

private:
    size_t index(Key key) const { return size_t((__uint128_t(key) * __uint128_t(count)) >> 64); }
    TTCluster* table = nullptr;
    size_t count = 0;
};

extern TranspositionTable TT;

// Mate scores are stored relative to the node, not the root
inline int score_to_tt(int s, int ply) {
    if (s >= VALUE_MATE_IN_MAX) return s + ply;
    if (s <= -VALUE_MATE_IN_MAX) return s - ply;
    return s;
}
inline int score_from_tt(int s, int ply, int rule50) {
    if (s == VALUE_NONE) return VALUE_NONE;
    if (s >= VALUE_MATE_IN_MAX) {
        if (VALUE_MATE - s > 99 - rule50) return VALUE_MATE_IN_MAX - 1;  // mate may not be reachable before 50-move
        return s - ply;
    }
    if (s <= -VALUE_MATE_IN_MAX) {
        if (VALUE_MATE + s > 99 - rule50) return -VALUE_MATE_IN_MAX + 1;
        return s + ply;
    }
    return s;
}
