#include "uci.h"
#include "datagen.h"
#include "eval.h"
#include "nnue.h"
#include "perft.h"
#include "search.h"
#include "tt.h"
#include <algorithm>
#include <cctype>
#include <cstring>
#include <iostream>
#include <sstream>

static const char* StartFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

static void set_position(Position& pos, std::istringstream& is) {
    std::string tok, fen;
    is >> tok;
    if (tok == "startpos") {
        fen = StartFen;
        is >> tok;  // "moves" (if present)
    } else if (tok == "fen") {
        while (is >> tok && tok != "moves") fen += tok + " ";
    } else return;
    if (!Position::valid_fen(fen)) {
        std::cout << "info string illegal position ignored: " << fen << std::endl;
        return;
    }
    pos.set_fen(fen);
    while (is >> tok) {
        Move m = pos.parse_uci(tok);
        if (!m) break;
        pos.make_move(m);
    }
}

static void go(Position& pos, std::istringstream& is) {
    Limits l;
    std::string tok;
    bool moves = false;  // reading the list after "searchmoves"
    while (is >> tok) {
        if (tok == "wtime") { is >> l.time[WHITE]; l.timed[WHITE] = true; }
        else if (tok == "btime") { is >> l.time[BLACK]; l.timed[BLACK] = true; }
        else if (tok == "winc") is >> l.inc[WHITE];
        else if (tok == "binc") is >> l.inc[BLACK];
        else if (tok == "movestogo") is >> l.movestogo;
        else if (tok == "depth") is >> l.depth;
        else if (tok == "nodes") is >> l.nodes;
        else if (tok == "movetime") is >> l.movetime;
        else if (tok == "mate") is >> l.mate;
        else if (tok == "infinite") l.infinite = true;
        else if (tok == "ponder") l.ponder = true;
        else if (tok == "searchmoves") moves = true;
        else if (moves) { if (Move m = pos.parse_uci(tok)) l.searchmoves.push_back(m); }
        else if (tok == "perft") { int d; is >> d; perft_divide(pos, d); return; }
    }
    Search::start(pos, l);
}

static Position gPos;
static bool gPosInit = false;

bool UCI::command(const std::string& line) {
    Position& pos = gPos;
    if (!gPosInit) { pos.set_fen(StartFen); gPosInit = true; }
    std::istringstream is(line);
    std::string cmd;
    is >> cmd;
    if (cmd == "uci") {
        std::cout << "id name Tesseract 1.3-dev\nid author Mihir (AI-built with Claude)\n"
                  << "option name Hash type spin default 64 min 1 max 32768\n"
                  << "option name Threads type spin default 1 min 1 max 64\n"
                  << "option name Ponder type check default false\n"
                  << "option name MultiPV type spin default 1 min 1 max 5\n"
                  << "option name Move Overhead type spin default 30 min 0 max 5000\n"
                  << "option name EvalFile type string default <embedded>\n"
                  << "option name UseNNUE type check default true\n"
                  << "uciok" << std::endl;
    } else if (cmd == "isready") {
        std::cout << "readyok" << std::endl;
    } else if (cmd == "setoption") {
        std::string tok, name, value;
        is >> tok;  // name
        while (is >> tok && tok != "value") name += (name.empty() ? "" : " ") + tok;
        std::getline(is >> std::ws, value);  // the rest of the line: a file path may contain spaces
        while (!value.empty() && std::isspace((unsigned char)value.back())) value.pop_back();
        // UCI: option names do not depend on upper or lower case
        for (const char* known : {"Hash", "Threads", "MultiPV", "Move Overhead", "EvalFile", "UseNNUE", "Ponder"})
            if (name.size() == std::strlen(known) && std::equal(name.begin(), name.end(), known, [](unsigned char a, unsigned char b) { return std::tolower(a) == std::tolower(b); })) name = known;
        auto num = [&](int lo, int hi) {
            try { return std::clamp(std::stoi(value), lo, hi); } catch (...) { return lo; }
        };
        if (name.rfind("T_", 0) == 0) {
            Search::wait();
            if (!Search::set_param(name.substr(2), num(-1000000, 1000000))) std::cout << "info string unknown param " << name << std::endl;
        } else if (name == "Hash") { Search::wait(); TT.resize(num(1, 32768)); }
        else if (name == "Threads") Search::set_threads(num(1, 64));
        else if (name == "Move Overhead") Search::moveOverhead = num(0, 5000);
        else if (name == "EvalFile") {
            Search::wait();
            if (NNUE::load(value)) std::cout << "info string loaded net " << value << std::endl;
            else std::cout << "info string failed to load net " << value << std::endl;
            pos.set_fen(pos.fen());
        } else if (name == "WebLevel") { Search::wait(); Search::skillLevel = num(0, 10); if (Search::skillLevel == 0 || Search::skillLevel == 10) Search::evalNoise = 0; }
        else if (name == "MultiPV") { Search::wait(); Search::multiPV = num(1, 5); }
        else if (name == "EvalNoise") { Search::wait(); Search::evalNoise = num(0, 1000); }
        else if (name == "NoiseSeed") { Search::wait(); Search::noiseSeed = 0x9E3779B97F4A7C15ULL ^ uint64_t(num(0, 2000000000)); }
        else if (name == "UseNNUE") {
            Search::wait();
            bool on = value == "true";
            if (on && !NNUE::load_embedded()) std::cout << "info string no embedded net" << std::endl;
            else NNUE::set_enabled(on);
            pos.set_fen(pos.fen());
        }
    } else if (cmd == "ucinewgame") {
        Search::new_game();
    } else if (cmd == "position") {
        Search::wait();
        set_position(pos, is);
    } else if (cmd == "go") {
        go(pos, is);
    } else if (cmd == "stop") {
        Search::stop = true;
        Search::wait();
    } else if (cmd == "ponderhit") {
        Search::ponderhit();
    } else if (cmd == "quit") {
        Search::stop = true;
        return false;
    } else if (cmd == "d") {
        pos.print();
    } else if (cmd == "eval") {
        std::cout << "eval (stm): " << Eval::evaluate(pos) << std::endl;
    } else if (cmd == "bench") {
        int d = 13;
        is >> d;
        Search::bench(d);
    } else if (cmd == "datagen") {
        std::string file = "data/train.bin";
        int64_t target = 1000000;
        int thr = 7;
        uint64_t nodes = 5000, seed = 1;
        is >> file >> target >> thr >> nodes >> seed;
        Datagen::run(file, target, thr, nodes, seed);
    } else if (cmd == "perftsuite") {
        perft_suite();
    } else if (cmd == "nnuecheck") {
        nnue_check();
    } else if (cmd == "selftest") {
        selftest();
    }

    return true;
}

void UCI::loop(int argc, char** argv) {
    std::string line;
    if (argc > 1) {  // allow "tesseract bench" etc. as a one-shot command
        for (int i = 1; i < argc; i++) line += std::string(argv[i]) + " ";
        command(line);
    } else {
        while (std::getline(std::cin, line))
            if (!command(line)) break;
    }
    Search::stop = true;
    Search::wait();
}
