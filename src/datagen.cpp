// Self-play data generation for NNUE training.
// Each worker plays independent games at a fixed soft node count and records quiet positions
// with the search score (White's view) and the final game result.
#include "datagen.h"
#include "search.h"
#include "tt.h"
#include <atomic>
#include <chrono>
#include <cstdio>
#include <iostream>
#include <mutex>
#include <random>
#include <thread>
#include <vector>
#include <pthread.h>

PackedPos PackedPos::pack(const Position& pos, int whiteScore, int result) {
    PackedPos p{};
    p.occ = pos.pieces();
    Bitboard b = p.occ;
    int i = 0;
    while (b) {
        Square s = pop_lsb(b);
        uint8_t v = uint8_t(pos.piece_on(s));
        p.pcs[i / 2] |= (i & 1) ? uint8_t(v << 4) : v;
        i++;
    }
    p.score = int16_t(whiteScore);
    p.result = uint8_t(result);
    p.stm = uint8_t(pos.side_to_move());
    p.ksq[0] = uint8_t(pos.king_sq(WHITE));
    p.ksq[1] = uint8_t(pos.king_sq(BLACK));
    return p;
}

void Datagen::run(const std::string& path, int64_t target, int nthreads, uint64_t nodes, uint64_t seed) {
    FILE* f = fopen(path.c_str(), "ab");
    if (!f) { std::cerr << "cannot open " << path << "\n"; return; }
    std::mutex mu;
    std::atomic<int64_t> written{0}, games{0};
    std::atomic<bool> done{false};
    auto t0 = std::chrono::steady_clock::now();

    auto worker = [&](int tid) {
        std::mt19937_64 rng(seed * 1000003 + tid * 7919 + std::chrono::steady_clock::now().time_since_epoch().count());
        auto th = std::make_unique<SearchThread>();
        TranspositionTable tt;
        tt.resize(16);
        std::atomic<bool> stopFlag{false};
        th->tt = &tt;
        th->stopPtr = &stopFlag;
        th->id = 1;  // never the "main" thread: no output, no clock
        th->softNodes = nodes;
        th->hardNodes = nodes * 8;
        std::vector<PackedPos> buf;

        while (!done) {
            tt.clear();
            th->clear();
            Position pos;
            pos.set_fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
            int randomPlies = 8 + int(rng() % 2);
            bool ok = true;
            for (int i = 0; i < randomPlies; i++) {
                MoveList l;
                pos.legal_moves(l);
                if (!l.size) { ok = false; break; }
                pos.make_move(l.moves[rng() % l.size]);
            }
            MoveList l0;
            pos.legal_moves(l0);
            if (!ok || !l0.size) continue;

            auto search = [&](uint64_t soft) {
                th->pos = pos;
                th->nodes = 0;
                th->softNodes = soft;
                th->hardNodes = soft * 8;
                stopFlag = false;
                tt.new_search();
                th->search_root();
                return std::pair<Move, int>(th->bestMove, th->bestScore);
            };
            // reject wildly unbalanced openings
            auto [m0, s0] = search(nodes);
            if (std::abs(s0) > 400) continue;

            std::vector<PackedPos> game;
            std::vector<int> scores;
            int result = 1;  // 0 black wins, 1 draw, 2 white wins
            int winPlies = 0, drawPlies = 0;
            for (int ply = 0; ; ply++) {
                MoveList legal;
                pos.legal_moves(legal);
                if (!legal.size) { result = pos.in_check() ? (pos.side_to_move() == WHITE ? 0 : 2) : 1; break; }
                if (pos.is_draw(0) || ply > 500) { result = 1; break; }
                auto [m, score] = search(nodes);
                if (!m) break;
                int whiteScore = pos.side_to_move() == WHITE ? score : -score;
                // adjudication
                if (std::abs(score) >= 2000) {
                    if (++winPlies >= 6) { result = whiteScore > 0 ? 2 : 0; break; }
                } else winPlies = 0;
                if (ply >= 60 && std::abs(score) <= 10) {
                    if (++drawPlies >= 10) { result = 1; break; }
                } else drawPlies = 0;

                if (!pos.in_check() && m.is_quiet() && std::abs(score) < 2000)
                    game.push_back(PackedPos::pack(pos, whiteScore, 0));
                pos.make_move(m);
            }
            for (auto& p : game) p.result = uint8_t(result);
            games++;
            buf.insert(buf.end(), game.begin(), game.end());
            if (buf.size() >= 4096) {
                std::lock_guard<std::mutex> lk(mu);
                fwrite(buf.data(), sizeof(PackedPos), buf.size(), f);
                fflush(f);
                int64_t w = written += buf.size();
                buf.clear();
                double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
                if (tid == 0 || w >= target)
                    fprintf(stderr, "datagen: %lld positions, %lld games, %.0f pos/s\n", (long long)w, (long long)games.load(), w / s);
                if (w >= target) done = true;
            }
        }
        std::lock_guard<std::mutex> lk(mu);
        fwrite(buf.data(), sizeof(PackedPos), buf.size(), f);
        written += buf.size();
    };
    // search recursion needs a big stack (std::thread gets 512K on macOS): use pthreads with 64MB stacks
    std::vector<pthread_t> pts(nthreads);
    struct Arg { decltype(worker)* w; int id; };
    std::vector<Arg> args(nthreads);
    for (int i = 0; i < nthreads; i++) {
        args[i] = {&worker, i};
        pthread_attr_t attr;
        pthread_attr_init(&attr);
        pthread_attr_setstacksize(&attr, 64 * 1024 * 1024);
        pthread_create(&pts[i], &attr, [](void* a) -> void* { auto* x = static_cast<Arg*>(a); (*x->w)(x->id); return nullptr; }, &args[i]);
        pthread_attr_destroy(&attr);
    }
    for (auto& t : pts) pthread_join(t, nullptr);
    fclose(f);
    std::cerr << "datagen done: " << written.load() << " positions\n";
}
