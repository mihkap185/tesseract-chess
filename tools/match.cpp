// Tesseract match runner: plays engine A vs engine B with paired openings, in parallel,
// and reports W/D/L, Elo +- 95% error and an SPRT log-likelihood ratio.
//
// usage: match A B [games=200] [conc=6] [tc=8+0.08] [elo0=0] [elo1=5] [optsA] [optsB]
//   tc: base seconds + increment seconds; or "nN" for fixed nodes (e.g. n20000)
//   opts: "Hash=16,Threads=1"
#include "../src/bitboard.h"
#include "../src/position.h"
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <iostream>
#include <mutex>
#include <random>
#include <signal.h>
#include <sstream>
#include <spawn.h>
#include <string>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>
#include <unordered_map>
#include <vector>

extern char** environ;
using Clock = std::chrono::steady_clock;

struct Engine {
    pid_t pid = -1;
    int in = -1, out = -1;  // write to in, read from out
    std::string buf;

    bool start(const std::string& path) {
        int p2c[2], c2p[2];
        if (pipe(p2c) || pipe(c2p)) return false;
        posix_spawn_file_actions_t fa;
        posix_spawn_file_actions_init(&fa);
        posix_spawn_file_actions_adddup2(&fa, p2c[0], 0);
        posix_spawn_file_actions_adddup2(&fa, c2p[1], 1);
        posix_spawn_file_actions_addclose(&fa, p2c[1]);
        posix_spawn_file_actions_addclose(&fa, c2p[0]);
        char* argv[] = {const_cast<char*>(path.c_str()), nullptr};
        int rc = posix_spawn(&pid, path.c_str(), &fa, nullptr, argv, environ);
        posix_spawn_file_actions_destroy(&fa);
        close(p2c[0]);
        close(c2p[1]);
        if (rc) return false;
        in = p2c[1];
        out = c2p[0];
        return true;
    }
    void send(const std::string& s) {
        std::string l = s + "\n";
        if (write(in, l.data(), l.size()) < 0) {}
    }
    // read a line; timeout in ms (<0 = forever). returns false on timeout/EOF
    bool readline(std::string& line, int64_t timeoutMs) {
        auto deadline = Clock::now() + std::chrono::milliseconds(timeoutMs < 0 ? 1000000000 : timeoutMs);
        while (true) {
            size_t nl = buf.find('\n');
            if (nl != std::string::npos) {
                line = buf.substr(0, nl);
                buf.erase(0, nl + 1);
                return true;
            }
            int64_t left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now()).count();
            if (left <= 0) return false;
            fd_set fds;
            FD_ZERO(&fds);
            FD_SET(out, &fds);
            timeval tv{long(left / 1000), int((left % 1000) * 1000)};
            int r = select(out + 1, &fds, nullptr, nullptr, &tv);
            if (r <= 0) continue;
            char tmp[4096];
            ssize_t n = read(out, tmp, sizeof(tmp));
            if (n <= 0) return false;
            buf.append(tmp, n);
        }
    }
    bool wait_for(const std::string& token, int64_t ms) {
        std::string l;
        while (readline(l, ms))
            if (l.rfind(token, 0) == 0) return true;
        return false;
    }
    void stop() {
        if (pid > 0) {
            send("quit");
            usleep(20000);
            kill(pid, SIGKILL);
            waitpid(pid, nullptr, 0);
            close(in);
            close(out);
            pid = -1;
        }
    }
};

struct Config {
    std::string pathA, pathB, optsA, optsB;
    int games = 200, conc = 6;
    double base = 8, inc = 0.08;
    int64_t nodes = 0;
    double elo0 = 0, elo1 = 5;
};

static void apply_opts(Engine& e, const std::string& opts) {
    std::stringstream ss(opts);
    std::string kv;
    while (std::getline(ss, kv, ',')) {
        auto eq = kv.find('=');
        if (eq == std::string::npos) continue;
        e.send("setoption name " + kv.substr(0, eq) + " value " + kv.substr(eq + 1));
    }
}

// result from White's perspective: 1 = white win, 0 = draw, -1 = black win; also returns reason
static int play_game(Engine* eng[2], const Config& cfg, const std::string& openFen, std::string& reason) {
    // eng[0] plays white
    Position pos;
    pos.set_fen(openFen);
    std::vector<Key> keys{pos.key()};
    std::string moves;
    int64_t timeLeft[2] = {int64_t(cfg.base * 1000), int64_t(cfg.base * 1000)};
    int64_t incMs = int64_t(cfg.inc * 1000);
    int winStreak[2] = {0, 0}, drawStreak = 0;
    for (int i = 0; i < 2; i++) { eng[i]->send("ucinewgame"); eng[i]->send("isready"); eng[i]->wait_for("readyok", 10000); }

    for (int ply = 0; ply < 600; ply++) {
        MoveList legal;
        pos.legal_moves(legal);
        Color stm = pos.side_to_move();
        if (legal.size == 0) {
            reason = pos.in_check() ? "mate" : "stalemate";
            return pos.in_check() ? (stm == WHITE ? -1 : 1) : 0;
        }
        if (pos.rule50() >= 100) { reason = "50-move"; return 0; }
        if (pos.insufficient_material()) { reason = "material"; return 0; }
        int reps = 0;
        for (Key k : keys) reps += k == pos.key();
        if (reps >= 3) { reason = "repetition"; return 0; }

        Engine* e = eng[stm];
        e->send("position fen " + openFen + (moves.empty() ? "" : " moves" + moves));
        std::string go;
        if (cfg.nodes) go = "go nodes " + std::to_string(cfg.nodes);
        else go = "go wtime " + std::to_string(timeLeft[WHITE]) + " btime " + std::to_string(timeLeft[BLACK]) +
                  " winc " + std::to_string(incMs) + " binc " + std::to_string(incMs);
        auto t0 = Clock::now();
        e->send(go);
        std::string line, best;
        int score = 0;
        bool haveScore = false;
        int64_t limit = cfg.nodes ? 60000 : timeLeft[stm] + 1000;
        while (e->readline(line, limit)) {
            if (line.rfind("bestmove", 0) == 0) { best = line.substr(9, line.find(' ', 9) - 9); break; }
            auto p = line.find(" score ");
            if (p != std::string::npos) {
                std::istringstream is(line.substr(p + 7));
                std::string kind;
                int v;
                is >> kind >> v;
                score = kind == "cp" ? v : (v > 0 ? 30000 - v : -30000 - v);
                haveScore = true;
            }
        }
        int64_t used = std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - t0).count();
        if (best.empty()) { reason = "timeout/crash"; return stm == WHITE ? -1 : 1; }
        if (!cfg.nodes) {
            timeLeft[stm] -= used;
            if (timeLeft[stm] < -50) { reason = "time forfeit"; return stm == WHITE ? -1 : 1; }
            timeLeft[stm] = std::max<int64_t>(timeLeft[stm], 1) + incMs;
        }
        Move m = pos.parse_uci(best);
        if (!m) { reason = "illegal move " + best; return stm == WHITE ? -1 : 1; }

        // adjudication
        if (haveScore) {
            int whiteScore = stm == WHITE ? score : -score;
            if (std::abs(score) >= 1000) {
                int side = whiteScore > 0 ? 0 : 1;
                winStreak[side]++;
                winStreak[side ^ 1] = 0;
                if (winStreak[side] >= 8) { reason = "adjudicated win"; return side == 0 ? 1 : -1; }
            } else winStreak[0] = winStreak[1] = 0;
            if (ply >= 80 && std::abs(score) <= 8) {
                if (++drawStreak >= 12) { reason = "adjudicated draw"; return 0; }
            } else drawStreak = 0;
        }
        pos.make_move(m);
        if (pos.rule50() == 0) keys.clear();
        keys.push_back(pos.key());
        moves += " " + best;
    }
    reason = "max length";
    return 0;
}

static std::vector<std::string> make_openings(int n, const std::string& enginePath) {
    // random 8-ply openings, kept only if roughly balanced by a quick search
    std::mt19937_64 rng(getenv("MATCH_SEED") ? strtoull(getenv("MATCH_SEED"), nullptr, 10) : 12345);
    Engine e;
    e.start(enginePath);
    e.send("uci");
    e.wait_for("uciok", 5000);
    std::vector<std::string> out;
    while ((int)out.size() < n) {
        Position pos;
        pos.set_fen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
        bool ok = true;
        for (int i = 0; i < 8; i++) {
            MoveList l;
            pos.legal_moves(l);
            if (!l.size) { ok = false; break; }
            pos.make_move(l.moves[rng() % l.size]);
        }
        MoveList l;
        pos.legal_moves(l);
        if (!ok || !l.size) continue;
        e.send("position fen " + pos.fen());
        e.send("go depth 8");
        std::string line;
        int score = 99999;
        while (e.readline(line, 10000)) {
            auto p = line.find(" score cp ");
            if (p != std::string::npos) score = std::stoi(line.substr(p + 10));
            if (line.rfind("bestmove", 0) == 0) break;
        }
        if (std::abs(score) <= 100) out.push_back(pos.fen());
    }
    e.stop();
    return out;
}

int main(int argc, char** argv) {
    BB::init();
    Zobrist::init();
    signal(SIGPIPE, SIG_IGN);
    if (argc < 3) { std::cerr << "usage: match A B [games] [conc] [tc|nNODES] [elo0] [elo1] [optsA] [optsB]\n"; return 1; }
    Config cfg;
    cfg.pathA = argv[1];
    cfg.pathB = argv[2];
    if (argc > 3) cfg.games = atoi(argv[3]);
    if (argc > 4) cfg.conc = atoi(argv[4]);
    if (argc > 5) {
        std::string tc = argv[5];
        if (tc[0] == 'n') cfg.nodes = atoll(tc.c_str() + 1);
        else { auto p = tc.find('+'); cfg.base = atof(tc.substr(0, p).c_str()); cfg.inc = p == std::string::npos ? 0 : atof(tc.substr(p + 1).c_str()); }
    }
    if (argc > 6) cfg.elo0 = atof(argv[6]);
    if (argc > 7) cfg.elo1 = atof(argv[7]);
    if (argc > 8) cfg.optsA = argv[8];
    if (argc > 9) cfg.optsB = argv[9];

    auto openings = make_openings((cfg.games + 1) / 2, cfg.pathA);
    std::cerr << "openings ready: " << openings.size() << "\n";

    std::mutex mu;
    std::atomic<int> next{0};
    int w = 0, d = 0, l = 0;  // from A's perspective
    int penta[5] = {0, 0, 0, 0, 0};  // pair results LL, LD, DD/WL, WD, WW
    std::unordered_map<std::string, int> reasons;
    auto t0 = Clock::now();

    auto llr_of = [&](double elo0, double elo1) {
        // pentanomial GSPRT (as in fishtest / fastchess)
        int N = penta[0] + penta[1] + penta[2] + penta[3] + penta[4];
        if (N < 2) return 0.0;
        double sc[5] = {0, 0.25, 0.5, 0.75, 1};
        double mean = 0, var = 0;
        for (int i = 0; i < 5; i++) mean += sc[i] * penta[i] / N;
        for (int i = 0; i < 5; i++) var += penta[i] / double(N) * (sc[i] - mean) * (sc[i] - mean);
        if (var <= 0) return 0.0;
        auto s = [](double elo) { return 1 / (1 + std::pow(10, -elo / 400)); };
        double s0 = s(elo0), s1 = s(elo1);
        return (s1 - s0) * (2 * mean - s0 - s1) / (2 * var / N) ;
    };
    auto report = [&](bool final) {
        int n = w + d + l;
        if (!n) return;
        double score = (w + 0.5 * d) / n;
        double sd = std::sqrt((w * std::pow(1 - score, 2) + d * std::pow(0.5 - score, 2) + l * std::pow(score, 2)) / n / n);
        auto elo = [](double s) { s = std::clamp(s, 1e-6, 1 - 1e-6); return -400 * std::log10(1 / s - 1); };
        double e = elo(score), lo = elo(score - 1.96 * sd), hi = elo(score + 1.96 * sd);
        double llr = llr_of(cfg.elo0, cfg.elo1);
        double bound = std::log((1 - 0.05) / 0.05);
        double secs = std::chrono::duration<double>(Clock::now() - t0).count();
        fprintf(stderr, "%s games %d: +%d =%d -%d  score %.1f%%  elo %+.1f +- %.1f  LLR %.2f [%.2f, %.2f]  (%.0fs)\n",
                final ? "FINAL" : "     ", n, w, d, l, 100 * score, e, (hi - lo) / 2, llr, -bound, bound, secs);
    };

    std::atomic<bool> sprtDone{false};
    auto worker = [&]() {
        Engine a, b;
        a.start(cfg.pathA);
        b.start(cfg.pathB);
        for (Engine* e : {&a, &b}) { e->send("uci"); e->wait_for("uciok", 5000); }
        apply_opts(a, cfg.optsA);
        apply_opts(b, cfg.optsB);
        while (!sprtDone) {
            int pair = next.fetch_add(1);
            if (pair >= (int)openings.size()) break;
            int pairScore = 0;  // A points * 2 over two games (0..4)
            for (int g = 0; g < 2; g++) {
                Engine* eng[2] = {g == 0 ? &a : &b, g == 0 ? &b : &a};
                std::string reason;
                int r = play_game(eng, cfg, openings[pair], reason);
                int aRes = g == 0 ? r : -r;
                std::lock_guard<std::mutex> lk(mu);
                if (aRes > 0) w++; else if (aRes < 0) l++; else d++;
                pairScore += aRes + 1;
                reasons[reason]++;
                if (reason.find("illegal") != std::string::npos || reason.find("crash") != std::string::npos || reason.find("forfeit") != std::string::npos)
                    fprintf(stderr, "!! %s (game %d, A %s)\n", reason.c_str(), w + d + l, g == 0 ? "white" : "black");
                // a crash kills the engine; restart
                if (reason.find("crash") != std::string::npos) {
                    for (Engine* e : {&a, &b}) { e->stop(); }
                    a.start(cfg.pathA); b.start(cfg.pathB);
                    for (Engine* e : {&a, &b}) { e->send("uci"); e->wait_for("uciok", 5000); }
                    apply_opts(a, cfg.optsA); apply_opts(b, cfg.optsB);
                }
            }
            std::lock_guard<std::mutex> lk(mu);
            penta[pairScore]++;
            int n = w + d + l;
            if (n % 20 == 0) report(false);
            double bound = std::log((1 - 0.05) / 0.05);
            double llr = llr_of(cfg.elo0, cfg.elo1);
            if (cfg.elo1 > cfg.elo0 && (llr > bound || llr < -bound)) sprtDone = true;
        }
        a.stop();
        b.stop();
    };
    std::vector<std::thread> ts;
    for (int i = 0; i < cfg.conc; i++) ts.emplace_back(worker);
    for (auto& t : ts) t.join();
    report(true);
    fprintf(stderr, "pentanomial [%d %d %d %d %d]  reasons:", penta[0], penta[1], penta[2], penta[3], penta[4]);
    for (auto& [k, v] : reasons) fprintf(stderr, " %s=%d", k.c_str(), v);
    fprintf(stderr, "\n");
    return 0;
}
