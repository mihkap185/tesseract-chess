// Mihir bot as a UCI engine: the downloadable twin of the website bot (web/site/clone/worker.js + clone-core.js).
// Same steps, same numbers: opening book from his games -> two networks (Maia-2 / Maia4All, tuned on his games)
// -> Tesseract makes moves that throw the game away less likely -> draw one of his likely moves.
// The networks and the book are built into the program. GPL-3.0 (the networks come from Maia-2 / Maia4All), see LICENSE.
#include "../../../src/bitboard.h"
#include "../../../src/eval.h"
#include "../../../src/nnue.h"
#include "../../../src/position.h"
#include "../../../src/search.h"
#include "../../../src/tt.h"
#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <map>
#include <random>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

extern "C" void net_run(const uint8_t* file, const float* board, int people, float* logits);  // net.cpp

// ---- files built into the program ----
#define STR2(x) #x
#define STR(x) STR2(x)
#if defined(__APPLE__)
#define DATA_SECTION ".section __DATA,__const\n"
#define SYM(x) "_" #x
#else
#define DATA_SECTION ".section .rodata\n"
#define SYM(x) #x
#endif
#define EMBED(name, path)                                                                     \
    __asm__(DATA_SECTION ".globl " SYM(name) "\n.p2align 6\n" SYM(name) ":\n.incbin \"" STR(path) \
            "\"\n.globl " SYM(name##End) "\n" SYM(name##End) ":\n.byte 0\n.text\n");           \
    extern "C" const unsigned char name[];                                                    \
    extern "C" const unsigned char name##End[];
EMBED(gRapid, RAPID_BIN)
EMBED(gEnriched, ENRICHED_BIN)
EMBED(gCloneData, CLONE_DATA)

static const char* StartFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
static const int MOVES = 1880;
static const std::string FILES = "abcdefgh";

// ---- clone.txt: settings, the networks' move list, the opening book ----
struct Info {
    double share = 0, earlyShare = 0, homeNeeds = 0, tuned = 0, care = 0;
    std::unordered_map<std::string, int> index;
    std::map<std::string, std::vector<std::pair<std::string, double>>> book;
} info;

static void load_info() {
    std::istringstream in(std::string((const char*)gCloneData, size_t(gCloneDataEnd - gCloneData)));
    std::string line;
    std::getline(in, line);
    std::istringstream(line) >> info.share >> info.earlyShare >> info.homeNeeds >> info.tuned >> info.care;
    std::getline(in, line);
    std::istringstream vs(line);
    std::string m;
    for (int i = 0; vs >> m; i++) info.index[m] = i;
    while (std::getline(in, line)) {
        size_t bar = line.find('|');
        if (bar == std::string::npos) continue;
        std::istringstream ms(line.substr(bar + 1));
        double p;
        auto& e = info.book[line.substr(0, bar)];
        while (ms >> m >> p) e.push_back({m, p});
    }
}

// ---- the board as the networks see it (planes() in clone-core.js) ----
static std::vector<std::string> split(const std::string& s, char c) {
    std::vector<std::string> out;
    std::string cur;
    for (char ch : s) {
        if (ch == c) { out.push_back(cur); cur.clear(); } else cur += ch;
    }
    out.push_back(cur);
    return out;
}
static int sq_idx(const std::string& s) { return int(FILES.find(s[0])) + 8 * (s[1] - '1'); }
// The networks always look from the side to move, so Black's positions are turned upside down.
static std::string flip_move(const std::string& m) {
    std::string r = m;
    r[1] = char('1' + ('8' - m[1]));
    r[3] = char('1' + ('8' - m[3]));
    return r;
}
// piece letter on a square of the FEN's first field, or 0
static char piece_at(const std::string& placement, const std::string& sq) {
    auto rows = split(placement, '/');
    int f = 0, want = int(FILES.find(sq[0]));
    for (char ch : rows[8 - (sq[1] - '0')]) {
        if (isdigit((unsigned char)ch)) f += ch - '0';
        else { if (f == want) return ch; f++; }
        if (f > want) return 0;
    }
    return 0;
}
// Same square the training data used: set after every double pawn push, even when nobody can capture.
static std::string ep_square(const std::string& fen, const std::string& last) {
    auto parts = split(fen, ' ');
    if (last.empty()) return parts[3] == "-" ? "" : parts[3];
    if (last[0] != last[2] || std::abs(last[1] - last[3]) != 2) return "";
    char pc = piece_at(parts[0], last.substr(2, 2));
    if (pc != 'p' && pc != 'P') return "";
    return std::string(1, last[2]) + char('0' + ((last[1] - '0') + (last[3] - '0')) / 2);
}
static void planes(const std::string& fen, const std::string& last, float* out) {  // 64 squares x 18 planes
    std::fill(out, out + 64 * 18, 0.0f);
    auto parts = split(fen, ' ');
    bool black = parts[1] == "b";
    auto rows = split(parts[0], '/');
    for (int i = 0; i < 8; i++) {
        int f = 0;
        for (char ch : rows[i]) {
            if (isdigit((unsigned char)ch)) { f += ch - '0'; continue; }
            bool white = isupper((unsigned char)ch);
            int r = black ? i : 7 - i;
            out[(r * 8 + f) * 18 + int(std::string("PNBRQK").find(char(toupper(ch)))) + (white != black ? 0 : 6)] = 1;
            f++;
        }
    }
    std::string rights = black ? "kqKQ" : "KQkq", ep = ep_square(fen, last);
    for (int s = 0; s < 64; s++) {
        out[s * 18 + 12] = 1;
        for (int i = 0; i < 4; i++)
            if (parts[2].find(rights[i]) != std::string::npos) out[s * 18 + 13 + i] = 1;
    }
    if (!ep.empty()) out[sq_idx(black ? std::string(1, ep[0]) + char('1' + ('8' - ep[1])) : ep) * 18 + 17] = 1;
}

static std::vector<double> softmax(const float* z) {
    double m = -INFINITY, s = 0;
    for (int i = 0; i < MOVES; i++) m = std::max(m, double(z[i]));
    std::vector<double> o(MOVES);
    for (int i = 0; i < MOVES; i++) s += o[i] = std::exp(z[i] - m);
    for (double& v : o) v /= s;
    return o;
}

using Chances = std::vector<std::pair<std::string, double>>;  // move -> chance, in legal-move order

// { move: chance } from the two networks
static Chances network(const std::string& fen, const std::string& last, const std::vector<std::string>& legal, bool early) {
    static float board[64 * 18], logits[MOVES * 2];
    planes(fen, last, board);
    net_run(gRapid, board, 2, logits);
    auto plain = softmax(logits), tuned = softmax(logits + MOVES);
    net_run(gEnriched, board, 1, logits);
    auto me = softmax(logits);
    double t = info.tuned, share = early ? info.earlyShare : info.share, sum = 0;
    bool black = split(fen, ' ')[1] == "b";
    Chances p;
    for (auto& m : legal) {
        auto it = info.index.find(black ? flip_move(m) : m);
        double v = 0;
        if (it != info.index.end()) {
            int i = it->second;
            v = (1 - share) * ((1 - t) * plain[i] + t * tuned[i]) + share * me[i];
        }
        p.push_back({m, v});
        sum += v;
    }
    if (sum > 0) for (auto& e : p) e.second /= sum;
    return p;
}

// The networks never trained on the first 10 half-moves, and like to put a piece straight back where it started.
static bool goes_home(const std::string& fen, const std::string& m) {
    char pc = piece_at(split(fen, ' ')[0], m.substr(0, 2));
    int to = int(FILES.find(m[2]));
    if (!pc) return false;
    return pc >= 'a' ? m[3] == '8' && "rnbqkbnr"[to] == pc : m[3] == '1' && "RNBQKBNR"[to] == pc;
}

// ---- Tesseract: rules and a quick look at how bad a move is ----
static double win_pct(double cp) { return 50 + 50 * (2 / (1 + std::exp(-0.00368208 * std::max(-1500.0, std::min(1500.0, cp)))) - 1); }

// winning chances for the player who just moved, from a quick full-strength look (same as when it was tuned)
static double win_after(Position pos, Move m) {
    pos.make_move(m);
    MoveList list;
    pos.legal_moves(list);
    if (!list.size) return win_pct(pos.in_check() ? 1500 : 0);
    if (pos.insufficient_material()) return 50;
    Limits l;
    l.nodes = 20000;
    Search::start(pos, l);
    Search::wait();
    int s = Search::last_score();
    double cp = is_mate_score(s) ? (s > 0 ? 1500 : -1500) : s;
    return win_pct(-cp);
}

// Make moves that throw the game away less likely, as often as he avoids them.
static Chances care(const Chances& p, Position pos, bool early, const std::string& fen) {
    auto home = [&](const std::string& m) { return early && goes_home(fen, m); };
    double rest = 1;
    for (auto& [m, v] : p) if (home(m)) rest -= v;
    std::vector<std::pair<std::string, double>> ms;  // (move, chance) still in the running
    for (auto& [m, v] : p) if (v > (home(m) ? 0.01 : 0.01 * rest)) ms.push_back({m, v});
    std::map<std::string, double> val;
    double other = -INFINITY;
    for (auto& [m, v] : ms) {
        val[m] = win_after(pos, pos.parse_uci(m));
        if (!home(m)) other = std::max(other, val[m]);
    }
    std::vector<std::pair<std::string, double>> keep;
    for (auto& e : ms) if (!home(e.first) || val[e.first] > other + info.homeNeeds) keep.push_back(e);
    double best = -INFINITY, s = 0;
    for (auto& [m, v] : keep) best = std::max(best, val[m]);
    Chances q;
    for (auto& [m, v] : keep) { q.push_back({m, v * std::exp(-info.care * (best - val[m]))}); s += q.back().second; }
    for (auto& e : q) e.second /= s;
    return q;
}

// ---- one answer: his likely moves, most likely first ----
struct Answer { Chances list; std::string source; };
static Answer answer(const Position& pos, bool fromStart, const std::vector<std::string>& moves) {
    MoveList list;
    Position p = pos;
    p.legal_moves(list);
    std::vector<std::string> legal;
    for (int i = 0; i < list.size; i++) legal.push_back(move_to_uci(list.moves[i]));
    std::string fen = p.fen();
    auto f = split(fen, ' ');
    Answer a;
    auto bk = info.book.find(f[0] + " " + f[1] + " " + f[2]);
    if (bk != info.book.end()) {
        a.source = "book";
        a.list = bk->second;
    } else {
        a.source = "network";
        bool early = fromStart && moves.size() < 10;
        a.list = network(fen, moves.empty() ? "" : moves.back(), legal, early);
        a.list = care(a.list, p, early, fen);
    }
    std::erase_if(a.list, [&](auto& e) { return std::find(legal.begin(), legal.end(), e.first) == legal.end(); });
    std::stable_sort(a.list.begin(), a.list.end(), [](auto& x, auto& y) { return x.second > y.second; });
    return a;
}

// ---- UCI ----
int main() {
    BB::init();
    Zobrist::init();
    Eval::init();
    TT.resize(16);
    NNUE::load_embedded();
    Search::init();
    Search::silent = true;
    load_info();

    std::mt19937_64 rng(std::random_device{}());
    bool topOnly = false;
    Position pos;
    pos.set_fen(StartFen);
    bool fromStart = true;
    std::vector<std::string> moves;
    std::string line;
    while (std::getline(std::cin, line)) {
        std::istringstream is(line);
        std::string cmd;
        is >> cmd;
        if (cmd == "uci") {
            std::cout << "id name Mihir bot 1.0.1\nid author Mihir Kapoor (AI-built with Claude; networks from Maia-2 and Maia4All)\n"
                         "option name TopMoveOnly type check default false\n"
                         "option name Seed type spin default 0 min 0 max 2147483647\n"
                         "uciok" << std::endl;
        } else if (cmd == "isready") {
            std::cout << "readyok" << std::endl;
        } else if (cmd == "setoption") {
            std::string tok, name, value;
            bool inValue = false;
            while (is >> tok) {
                if (tok == "name") continue;
                if (tok == "value") { inValue = true; continue; }
                (inValue ? value : name) += (inValue ? value : name).empty() ? tok : " " + tok;
            }
            if (name == "TopMoveOnly") topOnly = value == "true";
            else if (name == "Seed" && value != "0") rng.seed(std::stoull(value));
        } else if (cmd == "ucinewgame") {
            Search::new_game();
        } else if (cmd == "position") {
            std::string tok, fen;
            is >> tok;
            const bool start = tok == "startpos";
            if (start) { fen = StartFen; is >> tok; }
            else if (tok == "fen") while (is >> tok && tok != "moves") fen += tok + " ";
            else continue;
            if (!Position::valid_fen(fen)) {
                std::cout << "info string illegal position ignored: " << fen << std::endl;
                continue;
            }
            fromStart = start;
            pos.set_fen(fen);
            moves.clear();
            while (is >> tok) {
                Move m = pos.parse_uci(tok);
                if (!m) break;
                pos.make_move(m);
                moves.push_back(tok);
            }
        } else if (cmd == "go") {
            Answer a = answer(pos, fromStart, moves);
            if (a.list.empty()) { std::cout << "bestmove 0000" << std::endl; continue; }
            std::string pick = a.list[0].first;
            if (!topOnly) {  // draw one of his likely moves: always playing the top one would be steadier than the real player
                double total = 0;
                for (auto& e : a.list) total += e.second;
                double x = std::uniform_real_distribution<double>(0, total)(rng);
                for (auto& e : a.list) if ((x -= e.second) <= 0) { pick = e.first; break; }
            }
            std::ostringstream o;
            o << "info string " << a.source << ":";
            for (size_t i = 0; i < a.list.size() && i < 5; i++)
                o << " " << a.list[i].first << " " << std::lround(a.list[i].second * 100) << "%";
            std::cout << o.str() << "\ninfo depth 1 pv " << pick << "\nbestmove " << pick << std::endl;
        } else if (cmd == "chances" || cmd == "rawchances") {
            // for testing against the website bot: "chances" = the full answer, "rawchances" = networks only.
            // One line: fen|last move|early|move chance move chance ... (every chance, full precision)
            Position p = pos;
            MoveList list;
            p.legal_moves(list);
            std::vector<std::string> legal;
            for (int i = 0; i < list.size; i++) legal.push_back(move_to_uci(list.moves[i]));
            bool early = fromStart && moves.size() < 10;
            Chances c = cmd == "chances" ? answer(pos, fromStart, moves).list
                                         : network(p.fen(), moves.empty() ? "" : moves.back(), legal, early);
            std::ostringstream o;
            o.precision(10);
            o << p.fen() << "|" << (moves.empty() ? "" : moves.back()) << "|" << early << "|";
            for (auto& [m, v] : c) o << m << " " << v << " ";
            std::cout << o.str() << std::endl;
        } else if (cmd == "quit") {
            break;
        }
        // "stop" and anything else: nothing to do, answers come straight away
    }
    return 0;
}
