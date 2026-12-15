#include "perft.h"
#include <chrono>
#include <iostream>
#include <cstring>

uint64_t perft(Position& pos, int depth) {
    MoveList list;
    pos.generate(list, GEN_ALL);
    uint64_t n = 0;
    for (Move m : list) {
        if (!pos.is_legal(m)) continue;
        if (depth == 1) { n++; continue; }
        pos.make_move(m);
        n += perft(pos, depth - 1);
        pos.unmake_move(m);
    }
    return depth == 0 ? 1 : n;
}

void perft_divide(Position& pos, int depth) {
    MoveList list;
    pos.legal_moves(list);
    uint64_t total = 0;
    auto t0 = std::chrono::steady_clock::now();
    for (Move m : list) {
        pos.make_move(m);
        uint64_t n = depth > 1 ? perft(pos, depth - 1) : 1;
        pos.unmake_move(m);
        total += n;
        std::cout << move_to_uci(m) << ": " << n << "\n";
    }
    double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    std::cout << "\nNodes: " << total << "  time " << s << "s  nps " << uint64_t(total / std::max(s, 1e-9)) << "\n";
}

// Standard test positions from chessprogramming.org/Perft_Results
bool perft_suite(int maxDepthCap) {
    struct T { const char* fen; int depth; uint64_t nodes; };
    const T tests[] = {
        {"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", 6, 119060324ULL},
        {"r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 5, 193690690ULL},
        {"8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", 7, 178633661ULL},
        {"r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", 6, 706045033ULL},
        {"rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", 5, 89941194ULL},
        {"r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10", 5, 164075551ULL},
        {"8/8/8/8/8/8/1k6/R3K2R w KQ - 0 1", 5, 0},  // depth smoke (no reference)
    };
    bool ok = true;
    uint64_t totalNodes = 0;
    auto t0 = std::chrono::steady_clock::now();
    for (const T& t : tests) {
        if (!t.nodes) continue;
        Position pos;
        pos.set_fen(t.fen);
        int d = std::min(t.depth, maxDepthCap);
        uint64_t expected = t.nodes;
        if (d != t.depth) { std::cout << "(skipping depth cap for " << t.fen << ")\n"; continue; }
        uint64_t n = perft(pos, d);
        totalNodes += n;
        bool pass = n == expected;
        ok &= pass;
        std::cout << (pass ? "PASS " : "FAIL ") << "d" << d << " " << n << " (expected " << expected << ")  " << t.fen << "\n";
    }
    double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    std::cout << (ok ? "ALL PASSED" : "SOME FAILED") << "  " << totalNodes << " nodes in " << s << "s, "
              << uint64_t(totalNodes / s / 1e6) << " Mnps\n";
    return ok;
}

// Validates is_pseudo_legal()+is_legal() against the generator, and incremental keys vs from-scratch.
static uint64_t selftest_rec(Position& pos, int depth, uint64_t& errors) {
    MoveList list; pos.legal_moves(list);
    // generator set
    static bool inGen[65536];
    for (Move m : list) inGen[m.data] = true;
    for (int d = 1; d < 65536; d++) {
        Move m{uint16_t(d)};
        bool ok = pos.is_pseudo_legal(m) && pos.is_legal(m);
        if (ok != inGen[d]) {
            if (errors++ < 10) std::cout << "pseudo_legal mismatch " << move_to_uci(m) << " flag " << m.flag() << " gen=" << inGen[d] << " in " << pos.fen() << "\n";
        }
    }
    for (Move m : list) inGen[m.data] = false;
    Position fresh; fresh.set_fen(pos.fen());
    if (fresh.key() != pos.key() || fresh.pawn_key() != pos.pawn_key() ||
        fresh.non_pawn_key(WHITE) != pos.non_pawn_key(WHITE) || fresh.non_pawn_key(BLACK) != pos.non_pawn_key(BLACK)) {
        if (errors++ < 10) std::cout << "key mismatch " << pos.fen() << "\n";
    }
    uint64_t n = 1;
    if (depth == 0) return n;
    for (Move m : list) { pos.make_move(m); n += selftest_rec(pos, depth - 1, errors); pos.unmake_move(m); }
    return n;
}

bool selftest() {
    const char* fens[] = {
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
        "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
        "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
    };
    uint64_t errors = 0, nodes = 0;
    for (auto f : fens) { Position p; p.set_fen(f); nodes += selftest_rec(p, 2, errors); }
    std::cout << "selftest: " << nodes << " positions, " << errors << " errors\n";
    return errors == 0;
}

static void nnue_rec(Position& pos, int depth, uint64_t& n, uint64_t& bad) {
    NNUE::Accumulator fresh;
    NNUE::refresh(pos, fresh);
    if (memcmp(&fresh, &pos.accumulator(), sizeof(fresh))) { if (bad++ < 5) std::cout << "acc mismatch " << pos.fen() << "\n"; }
    n++;
    if (!depth) return;
    MoveList l; pos.legal_moves(l);
    for (Move m : l) { pos.make_move(m); nnue_rec(pos, depth - 1, n, bad); pos.unmake_move(m); }
    if (depth >= 2 && !pos.in_check()) { pos.make_null(); nnue_rec(pos, 1, n, bad); pos.unmake_null(); }
}

bool nnue_check() {
    const char* fens[] = {"r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
                          "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
                          "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"};
    uint64_t n = 0, bad = 0;
    for (auto f : fens) { Position p; p.set_fen(f); nnue_rec(p, 3, n, bad); }
    std::cout << "nnue check: " << n << " positions, " << bad << " mismatches\n";
    return bad == 0;
}
