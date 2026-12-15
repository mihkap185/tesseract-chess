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

static const char* StartFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

extern "C" {

EMSCRIPTEN_KEEPALIVE int web_init(int hashMb) {
    BB::init();
    Zobrist::init();
    Eval::init();
    TT.resize(hashMb);
    bool ok = NNUE::load("/net.nnue");
    Search::init();
    return ok ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE void web_uci(const char* line) { UCI::command(line); }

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
