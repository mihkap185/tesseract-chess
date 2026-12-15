#include "bitboard.h"
#include <cstdlib>

Bitboard PawnAttacks[COLOR_NB][SQ_NB];
Bitboard KnightAttacks[SQ_NB];
Bitboard KingAttacks[SQ_NB];
Bitboard BetweenBB[SQ_NB][SQ_NB];
Bitboard LineBB[SQ_NB][SQ_NB];
Magic RookMagics[SQ_NB];
Magic BishopMagics[SQ_NB];

static Bitboard RookTable[0x19000];
static Bitboard BishopTable[0x1480];

std::string sq_name(Square s) {
    if (s == SQ_NONE) return "-";
    return std::string{char('a' + file_of(s)), char('1' + rank_of(s))};
}

std::string move_to_uci(Move m) {
    if (!m) return "0000";
    std::string s = sq_name(m.from()) + sq_name(m.to());
    if (m.is_promo()) s += "nbrq"[m.promo_type() - KNIGHT];
    return s;
}

static Bitboard sliding_attack(const int dirs[4][2], Square sq, Bitboard occ) {
    Bitboard att = 0;
    for (int i = 0; i < 4; i++) {
        int f = file_of(sq), r = rank_of(sq);
        while (true) {
            f += dirs[i][0]; r += dirs[i][1];
            if (f < 0 || f > 7 || r < 0 || r > 7) break;
            Bitboard b = sq_bb(make_sq(f, r));
            att |= b;
            if (occ & b) break;
        }
    }
    return att;
}

static const int RookDirs[4][2] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
static const int BishopDirs[4][2] = {{1, 1}, {1, -1}, {-1, 1}, {-1, -1}};

// xorshift PRNG for finding magics deterministically
struct PRNG {
    uint64_t s;
    uint64_t rand() { s ^= s >> 12; s ^= s << 25; s ^= s >> 27; return s * 2685821657736338717ULL; }
    uint64_t sparse() { return rand() & rand() & rand(); }
};

static void init_magics(Magic magics[], Bitboard* table, const int dirs[4][2]) {
    PRNG rng{0x9E3779B97F4A7C15ULL};
    Bitboard occ[4096], ref[4096];
    int epoch[4096] = {}, cnt = 0;
    Bitboard* next = table;
    for (Square s = A1; s < SQ_NB; ++s) {
        Bitboard edges = ((RANK_1 | RANK_8) & ~rank_bb(rank_of(s))) | ((FILE_A | FILE_H) & ~file_bb(file_of(s)));
        Magic& m = magics[s];
        m.mask = sliding_attack(dirs, s, 0) & ~edges;
        int bits = popcount(m.mask);
        m.shift = 64 - bits;
        m.attacks = next;
        int size = 0;
        Bitboard b = 0;
        do {  // Carry-Rippler enumeration of subsets
            occ[size] = b;
            ref[size] = sliding_attack(dirs, s, b);
            size++;
            b = (b - m.mask) & m.mask;
        } while (b);
        next += size;
        while (true) {
            m.magic = 0;
            while (popcount((m.magic * m.mask) >> 56) < 6) m.magic = rng.sparse();
            cnt++;
            int i;
            for (i = 0; i < size; i++) {
                unsigned idx = m.index(occ[i]);
                if (epoch[idx] < cnt) { epoch[idx] = cnt; m.attacks[idx] = ref[i]; }
                else if (m.attacks[idx] != ref[i]) break;
            }
            if (i == size) break;
        }
    }
}

void BB::init() {
    for (Square s = A1; s < SQ_NB; ++s) {
        Bitboard b = sq_bb(s);
        PawnAttacks[WHITE][s] = pawn_attacks_bb<WHITE>(b);
        PawnAttacks[BLACK][s] = pawn_attacks_bb<BLACK>(b);
        KingAttacks[s] = shift<8>(b) | shift<-8>(b) | shift<1>(b) | shift<-1>(b) |
                         shift<9>(b) | shift<7>(b) | shift<-7>(b) | shift<-9>(b);
        Bitboard k = 0;
        const int kd[8][2] = {{1, 2}, {2, 1}, {2, -1}, {1, -2}, {-1, -2}, {-2, -1}, {-2, 1}, {-1, 2}};
        for (auto& d : kd) {
            int f = file_of(s) + d[0], r = rank_of(s) + d[1];
            if (f >= 0 && f < 8 && r >= 0 && r < 8) k |= sq_bb(make_sq(f, r));
        }
        KnightAttacks[s] = k;
    }
    init_magics(RookMagics, RookTable, RookDirs);
    init_magics(BishopMagics, BishopTable, BishopDirs);

    for (Square a = A1; a < SQ_NB; ++a)
        for (Square b = A1; b < SQ_NB; ++b) {
            BetweenBB[a][b] = sq_bb(b);
            LineBB[a][b] = 0;
            if (a == b) continue;
            if (bishop_attacks(a, 0) & sq_bb(b)) {
                LineBB[a][b] = (bishop_attacks(a, 0) & bishop_attacks(b, 0)) | sq_bb(a) | sq_bb(b);
                BetweenBB[a][b] |= bishop_attacks(a, sq_bb(b)) & bishop_attacks(b, sq_bb(a));
            } else if (rook_attacks(a, 0) & sq_bb(b)) {
                LineBB[a][b] = (rook_attacks(a, 0) & rook_attacks(b, 0)) | sq_bb(a) | sq_bb(b);
                BetweenBB[a][b] |= rook_attacks(a, sq_bb(b)) & rook_attacks(b, sq_bb(a));
            }
        }
}
