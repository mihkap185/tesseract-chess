#pragma once
#include "types.h"
#include <bit>

constexpr Bitboard FILE_A = 0x0101010101010101ULL;
constexpr Bitboard FILE_H = FILE_A << 7;
constexpr Bitboard RANK_1 = 0xFFULL;
constexpr Bitboard RANK_8 = RANK_1 << 56;

constexpr Bitboard sq_bb(Square s) { return 1ULL << s; }
constexpr Bitboard file_bb(int f) { return FILE_A << f; }
constexpr Bitboard rank_bb(int r) { return RANK_1 << (8 * r); }

inline int popcount(Bitboard b) { return std::popcount(b); }
inline Square lsb(Bitboard b) { assert(b); return Square(std::countr_zero(b)); }
inline Square msb(Bitboard b) { assert(b); return Square(63 - std::countl_zero(b)); }
inline Square pop_lsb(Bitboard& b) { Square s = lsb(b); b &= b - 1; return s; }
inline bool more_than_one(Bitboard b) { return b & (b - 1); }

template <int D> constexpr Bitboard shift(Bitboard b) {
    if constexpr (D == 8) return b << 8;
    else if constexpr (D == -8) return b >> 8;
    else if constexpr (D == 1) return (b & ~FILE_H) << 1;
    else if constexpr (D == -1) return (b & ~FILE_A) >> 1;
    else if constexpr (D == 9) return (b & ~FILE_H) << 9;
    else if constexpr (D == 7) return (b & ~FILE_A) << 7;
    else if constexpr (D == -7) return (b & ~FILE_H) >> 7;
    else if constexpr (D == -9) return (b & ~FILE_A) >> 9;
    else return 0;
}

template <Color C> constexpr Bitboard pawn_attacks_bb(Bitboard b) {
    return C == WHITE ? shift<7>(b) | shift<9>(b) : shift<-7>(b) | shift<-9>(b);
}

namespace BB {
void init();
}

extern Bitboard PawnAttacks[COLOR_NB][SQ_NB];
extern Bitboard KnightAttacks[SQ_NB];
extern Bitboard KingAttacks[SQ_NB];
extern Bitboard BetweenBB[SQ_NB][SQ_NB];  // squares strictly between, + the target square (for evasions)
extern Bitboard LineBB[SQ_NB][SQ_NB];     // full line through both squares, 0 if not aligned

struct Magic {
    Bitboard mask;
    Bitboard magic;
    Bitboard* attacks;
    int shift;
    unsigned index(Bitboard occ) const { return unsigned(((occ & mask) * magic) >> shift); }
};
extern Magic RookMagics[SQ_NB];
extern Magic BishopMagics[SQ_NB];

inline Bitboard bishop_attacks(Square s, Bitboard occ) { const Magic& m = BishopMagics[s]; return m.attacks[m.index(occ)]; }
inline Bitboard rook_attacks(Square s, Bitboard occ) { const Magic& m = RookMagics[s]; return m.attacks[m.index(occ)]; }
inline Bitboard queen_attacks(Square s, Bitboard occ) { return bishop_attacks(s, occ) | rook_attacks(s, occ); }

inline Bitboard attacks_bb(PieceType pt, Square s, Bitboard occ) {
    switch (pt) {
    case KNIGHT: return KnightAttacks[s];
    case BISHOP: return bishop_attacks(s, occ);
    case ROOK: return rook_attacks(s, occ);
    case QUEEN: return queen_attacks(s, occ);
    case KING: return KingAttacks[s];
    default: return 0;
    }
}

inline bool aligned(Square a, Square b, Square c) { return LineBB[a][b] & sq_bb(c); }
