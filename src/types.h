#pragma once
#include <cstdint>
#include <cstdlib>
#include <cassert>
#include <string>

using Bitboard = uint64_t;
using Key = uint64_t;
using Score = int;

enum Color : int { WHITE, BLACK, COLOR_NB = 2 };
constexpr Color operator~(Color c) { return Color(c ^ 1); }

enum PieceType : int { PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, PT_NB = 6, NO_PT = 6 };

// Piece = color * 6 + type, NO_PIECE = 12
enum Piece : int {
    W_PAWN, W_KNIGHT, W_BISHOP, W_ROOK, W_QUEEN, W_KING,
    B_PAWN, B_KNIGHT, B_BISHOP, B_ROOK, B_QUEEN, B_KING,
    NO_PIECE, PIECE_NB = 12
};
constexpr Piece make_piece(Color c, PieceType pt) { return Piece(c * 6 + pt); }
constexpr PieceType type_of(Piece p) { return PieceType(p % 6); }
constexpr Color color_of(Piece p) { return Color(p / 6); }

enum Square : int {
    A1, B1, C1, D1, E1, F1, G1, H1,
    A2, B2, C2, D2, E2, F2, G2, H2,
    A3, B3, C3, D3, E3, F3, G3, H3,
    A4, B4, C4, D4, E4, F4, G4, H4,
    A5, B5, C5, D5, E5, F5, G5, H5,
    A6, B6, C6, D6, E6, F6, G6, H6,
    A7, B7, C7, D7, E7, F7, G7, H7,
    A8, B8, C8, D8, E8, F8, G8, H8,
    SQ_NB = 64, SQ_NONE = 64
};
constexpr Square operator+(Square s, int d) { return Square(int(s) + d); }
constexpr Square operator-(Square s, int d) { return Square(int(s) - d); }
inline Square& operator++(Square& s) { return s = Square(int(s) + 1); }
constexpr int file_of(Square s) { return s & 7; }
constexpr int rank_of(Square s) { return s >> 3; }
constexpr Square make_sq(int f, int r) { return Square(r * 8 + f); }
constexpr Square flip(Square s) { return Square(s ^ 56); }  // vertical mirror
constexpr int relative_rank(Color c, Square s) { return c == WHITE ? rank_of(s) : 7 - rank_of(s); }
constexpr int relative_rank(Color c, int r) { return c == WHITE ? r : 7 - r; }
constexpr Square relative_sq(Color c, Square s) { return c == WHITE ? s : flip(s); }
constexpr int pawn_push(Color c) { return c == WHITE ? 8 : -8; }

enum CastlingRight : int {
    NO_CASTLING = 0, WHITE_OO = 1, WHITE_OOO = 2, BLACK_OO = 4, BLACK_OOO = 8, ALL_CASTLING = 15
};

// ---- Move: 16 bits. from(6) | to(6) << 6 | flag(4) << 12 ----
enum MoveFlag : int {
    QUIET = 0, DOUBLE_PUSH = 1, KING_CASTLE = 2, QUEEN_CASTLE = 3,
    CAPTURE = 4, EP_CAPTURE = 5,
    PR_KNIGHT = 8, PR_BISHOP = 9, PR_ROOK = 10, PR_QUEEN = 11,
    PC_KNIGHT = 12, PC_BISHOP = 13, PC_ROOK = 14, PC_QUEEN = 15
};

struct Move {
    uint16_t data = 0;
    constexpr Move() = default;
    constexpr explicit Move(uint16_t d) : data(d) {}
    constexpr Move(Square from, Square to, int flag) : data(uint16_t(from | (to << 6) | (flag << 12))) {}
    constexpr Square from() const { return Square(data & 63); }
    constexpr Square to() const { return Square((data >> 6) & 63); }
    constexpr int flag() const { return data >> 12; }
    constexpr bool is_capture() const { return flag() & CAPTURE; }
    constexpr bool is_promo() const { return flag() & 8; }
    constexpr bool is_castle() const { return flag() == KING_CASTLE || flag() == QUEEN_CASTLE; }
    constexpr bool is_ep() const { return flag() == EP_CAPTURE; }
    constexpr bool is_tactical() const { return flag() & 12; } // capture or promo
    constexpr bool is_quiet() const { return !is_tactical(); }
    constexpr PieceType promo_type() const { return PieceType((flag() & 3) + KNIGHT); }
    constexpr bool operator==(const Move& o) const { return data == o.data; }
    constexpr bool operator!=(const Move& o) const { return data != o.data; }
    constexpr explicit operator bool() const { return data != 0; }
    static constexpr Move none() { return Move(); }
    static constexpr Move null() { return Move(uint16_t(65)); } // B1->B1, never legal
};

// ---- Scores ----
constexpr int VALUE_INF = 32001;
constexpr int VALUE_NONE = 32002;
constexpr int VALUE_MATE = 32000;
constexpr int MAX_PLY = 246;
constexpr int VALUE_MATE_IN_MAX = VALUE_MATE - MAX_PLY;
constexpr int VALUE_TB_WIN = VALUE_MATE_IN_MAX - 1;  // anything above this is a mate score
constexpr bool is_mate_score(int v) { return v >= VALUE_MATE_IN_MAX || v <= -VALUE_MATE_IN_MAX; }
constexpr int mate_in(int ply) { return VALUE_MATE - ply; }
constexpr int mated_in(int ply) { return -VALUE_MATE + ply; }

std::string sq_name(Square s);
std::string move_to_uci(Move m);
