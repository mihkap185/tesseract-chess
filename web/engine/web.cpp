// Browser entry points (built with Emscripten, see web/engine/build.sh).
// web_uci() runs one UCI command; search output arrives through stdout (Module.print).
// web_rules() answers rules questions for the board: legal moves, check, FEN.
#include "../../src/bitboard.h"
#include "../../src/eval.h"
#include "../../src/nnue.h"
#include "../../src/position.h"
#include "../../src/search.h"
#include "../../src/tt.h"
#include "../../src/uci.h"
#include <emscripten/emscripten.h>
#include <sstream>
#include <string>
#ifdef __EMSCRIPTEN_PTHREADS__
#include <emscripten/eventloop.h>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>

// Multi-core build: commands go through a queue to a thread of their own, like stdin in the downloads. The page's
// worker never blocks, so "stop" gets through during a search and the engine's output keeps coming out.
static std::mutex qMutex;
static std::condition_variable qReady;
static std::deque<std::string> qLines;
static void uci_thread() {
    while (true) {
        std::unique_lock<std::mutex> lock(qMutex);
        qReady.wait(lock, [] { return !qLines.empty(); });
        std::string line = qLines.front();
        qLines.pop_front();
        lock.unlock();
        UCI::command(line);
    }
}
#endif

static const char* StartFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

extern "C" {

EMSCRIPTEN_KEEPALIVE int web_init(int hashMb) {
    BB::init();
    Zobrist::init();
    Eval::init();
    TT.resize(hashMb);
    bool ok = NNUE::load("/net.nnue");
    Search::init();
#ifdef __EMSCRIPTEN_PTHREADS__
    emscripten_runtime_keepalive_push();  // there is no main(): without this the program ends after the first output
    std::thread(uci_thread).detach();
#endif
    return ok ? 1 : 0;
}

#ifdef __EMSCRIPTEN_PTHREADS__
EMSCRIPTEN_KEEPALIVE void web_uci(const char* line) {
    { std::lock_guard<std::mutex> lock(qMutex); qLines.push_back(line); }
    qReady.notify_one();
}
#else
EMSCRIPTEN_KEEPALIVE void web_uci(const char* line) { UCI::command(line); }
#endif

// posCmd: "startpos moves e2e4 ..." or "fen <fen> moves ..."
// returns JSON: {"ok":true,"fen":"...","check":false,"insufficient":false,"moves":["e2e4",...]}
EMSCRIPTEN_KEEPALIVE const char* web_rules(const char* posCmd) {
    static std::string out;
    static Position pos;
    std::istringstream is(posCmd);
    std::string tok, fen;
    is >> tok;
    if (tok == "startpos") {
        fen = StartFen;
        is >> tok;
    } else if (tok == "fen") {
        while (is >> tok && tok != "moves") fen += tok + " ";
    } else {
        out = "{\"ok\":false}";
        return out.c_str();
    }
    pos.set_fen(fen);
    bool ok = true;
    while (is >> tok) {
        Move m = pos.parse_uci(tok);
        if (!m) { ok = false; break; }
        pos.make_move(m);
    }
    MoveList list;
    pos.legal_moves(list);
    out = "{\"ok\":";
    out += ok ? "true" : "false";
    out += ",\"fen\":\"" + pos.fen() + "\"";
    out += ",\"check\":";
    out += pos.in_check() ? "true" : "false";
    out += ",\"insufficient\":";
    out += pos.insufficient_material() ? "true" : "false";
    out += ",\"moves\":[";
    for (int i = 0; i < list.size; i++) {
        if (i) out += ",";
        out += "\"" + move_to_uci(list.moves[i]) + "\"";
    }
    out += "]}";
    return out.c_str();
}
}
