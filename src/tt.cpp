#include "tt.h"
#include <algorithm>
#include <cstdlib>
#include <cstring>
#if defined(_WIN32)
#include <malloc.h>
#endif
#include <thread>
#include <vector>

TranspositionTable TT;

static void* aligned_alloc64(size_t bytes) {
#if defined(_WIN32)
    return _aligned_malloc(bytes, 64);
#else
    return std::aligned_alloc(64, (bytes + 63) / 64 * 64);
#endif
}

static void aligned_free64(void* p) {
#if defined(_WIN32)
    _aligned_free(p);
#else
    std::free(p);
#endif
}

TranspositionTable::~TranspositionTable() { aligned_free64(table); }

void TranspositionTable::resize(size_t mb) {
    aligned_free64(table);
    count = mb * 1024 * 1024 / sizeof(TTCluster);
    table = static_cast<TTCluster*>(aligned_alloc64(count * sizeof(TTCluster)));
    clear();
}

void TranspositionTable::clear() {
#ifdef __EMSCRIPTEN__
    std::memset(table, 0, count * sizeof(TTCluster));
    gen = 0;
    return;
#endif
    // parallel clear for big tables
    size_t nthreads = 4, chunk = count / nthreads;
    std::vector<std::thread> ts;
    for (size_t i = 0; i < nthreads; i++) {
        size_t start = i * chunk, len = i == nthreads - 1 ? count - start : chunk;
        ts.emplace_back([=, this] { std::memset(table + start, 0, len * sizeof(TTCluster)); });
    }
    for (auto& t : ts) t.join();
    gen = 0;
}

TTEntry* TranspositionTable::probe(Key key, bool& found) const {
    TTCluster& c = table[index(key)];
    const uint16_t k16 = uint16_t(key);
    for (auto& e : c.e)
        if (e.key16 == k16 && e.depth) { found = true; return &e; }
    found = false;
    // replacement: lowest (depth - 8 * age)
    TTEntry* rep = &c.e[0];
    // 263 = 256 + 7: the low 3 bits of genBound (pv, bound) must not borrow from the generation above them
    auto worth = [&](const TTEntry& e) { int age = ((263 + gen - e.genBound) & 0xF8) >> 3; return int(e.depth) - 4 * age; };
    for (int i = 1; i < 3; i++)
        if (worth(c.e[i]) < worth(*rep)) rep = &c.e[i];
    return rep;
}

void TranspositionTable::store(TTEntry* e, Key key, int score, int eval, Bound b, int depth, Move m, bool pv) {
    const uint16_t k16 = uint16_t(key);
    if (m || k16 != e->key16) e->move = m.data;
    // keep deeper entries for the same position unless exact or much older
    if (b == BOUND_EXACT || k16 != e->key16 || depth + 4 + 2 * pv > e->d() || (e->genBound & 0xF8) != gen) {
        e->key16 = k16;
        e->score = int16_t(score);
        e->eval = int16_t(eval);
        e->depth = uint8_t(std::clamp(depth, -1, 250) + 2);
        e->genBound = uint8_t(gen | (pv << 2) | b);
    }
}

int TranspositionTable::hashfull() const {
    int n = 0;
    for (int i = 0; i < 1000; i++)
        for (auto& e : table[i].e) n += e.depth && (e.genBound & 0xF8) == gen;
    return n / 3;
}
