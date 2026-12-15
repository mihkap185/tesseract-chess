#include "bitboard.h"
#include "eval.h"
#include "nnue.h"
#include "position.h"
#include "search.h"
#include "tt.h"
#include "uci.h"

int main(int argc, char** argv) {
    BB::init();
    Zobrist::init();
    Eval::init();
    TT.resize(64);
    NNUE::load_embedded();
    Search::init();
    UCI::loop(argc, argv);
    return 0;
}
