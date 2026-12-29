#pragma once
#include "bitboard.h"
#include "nnue.h"
#include <string>
#include <vector>

namespace Zobrist {
extern Key psq[PIECE_NB][SQ_NB];
extern Key castling[16];
extern Key ep[8];
extern Key side;
void init();
}

struct StateInfo {
    Key key;
    Key pawnKey;
    Key nonPawnKey[2];
    int castling;
    Square ep;
    int rule50;
    int pliesFromNull;
    Piece captured;
    Bitboard checkers;
    Bitboard blockers;   // pieces (both colors) shielding the side-to-move king from enemy sliders
    Bitboard pinners;    // enemy sliders pinning something to our king
};

struct MoveList {
    union { Move moves[256]; };  // left unset: filling it on every use costs time
    int size;
    MoveList() : size(0) {}
    void add(Move m) { if (size < 256) moves[size++] = m; }  // legal chess never has more than 218 moves
    Move* begin() { return moves; }
    Move* end() { return moves + size; }
};

enum GenType { GEN_NOISY, GEN_QUIET, GEN_ALL };

// The network's first layer for one position. After a move only the change is noted; it is worked out when an
// evaluation needs it, because many positions are cut off before that.
struct AccEntry {
    NNUE::Accumulator acc;
    bool ready;
    int nadd, nsub;
    Piece addP[2], subP[2];
    Square addS[2], subS[2];
    AccEntry() {}  // left unset on purpose
};

class Position {
public:
    void set_fen(const std::string& fen);
    static bool valid_fen(const std::string& fen);  // one king each, no pawns on the back ranks, side not to move not in check
    std::string fen() const;
    void print() const;

    // Accessors
    Piece piece_on(Square s) const { return board[s]; }
    Bitboard pieces() const { return byColor[WHITE] | byColor[BLACK]; }
    Bitboard pieces(Color c) const { return byColor[c]; }
    Bitboard pieces(PieceType pt) const { return byType[pt]; }
    Bitboard pieces(Color c, PieceType pt) const { return byColor[c] & byType[pt]; }
    Bitboard pieces(PieceType a, PieceType b) const { return byType[a] | byType[b]; }
    Bitboard pieces(Color c, PieceType a, PieceType b) const { return byColor[c] & (byType[a] | byType[b]); }
    Square king_sq(Color c) const { return lsb(pieces(c, KING)); }
    Color side_to_move() const { return stm; }
    const StateInfo& st() const { return states.back(); }
    Key key() const { return st().key; }
    Key pawn_key() const { return st().pawnKey; }
    Key non_pawn_key(Color c) const { return st().nonPawnKey[c]; }
    Bitboard checkers() const { return st().checkers; }
    bool in_check() const { return st().checkers != 0; }
    int rule50() const { return st().rule50; }
    int game_ply() const { return gamePly; }
    Square ep_square() const { return st().ep; }
    int castling_rights() const { return st().castling; }
    Piece captured_piece() const { return st().captured; }
    Piece moved_piece(Move m) const { return board[m.from()]; }
    bool has_non_pawns(Color c) const { return pieces(c) & ~pieces(PAWN, KING); }

    Bitboard attackers_to(Square s, Bitboard occ) const;
    bool attacked_by(Color c, Square s, Bitboard occ) const;

    // Moves
    void make_move(Move m);
    void unmake_move(Move m);
    void make_null();
    void unmake_null();
    bool is_legal(Move m) const;         // m must be pseudo-legal
    bool is_pseudo_legal(Move m) const;  // validate arbitrary move (TT, killers)
    bool gives_check_after() const { return in_check(); }
    void generate(MoveList& list, GenType type) const;
    void legal_moves(MoveList& list);
    Move parse_uci(const std::string& s);

    // Search helpers
    bool see_ge(Move m, int threshold) const;
    bool is_repetition(int ply) const;
    bool is_draw(int ply) const;
    bool insufficient_material() const;
    Key key_after(Move m) const;  // approximate (for TT prefetch)

    int non_pawn_material(Color c) const;
    const NNUE::Accumulator& accumulator() const;

    static constexpr int SEEValue[7] = {100, 300, 300, 500, 900, 0, 0};

private:
    void put_piece(Piece p, Square s);
    void remove_piece(Square s);
    void move_piece(Square from, Square to);
    void update_pins();
    template <Color Us> void gen(MoveList& list, GenType type) const;

    Piece board[SQ_NB];
    Bitboard byType[PT_NB];
    Bitboard byColor[COLOR_NB];
    Color stm;
    int gamePly;
    std::vector<StateInfo> states;
    mutable std::vector<AccEntry> accs;
    int castleMask[SQ_NB];
};

std::string move_to_uci(Move m);
