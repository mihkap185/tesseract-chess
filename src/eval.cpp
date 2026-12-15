#include "eval.h"
#include "nnue.h"

// Tapered hand-crafted evaluation. Tables are written from White's view with a8 first
// (as on a printed board); index = sq ^ 56 for White, sq for Black.
namespace {

constexpr int MgValue[6] = {82, 337, 365, 477, 1025, 0};
constexpr int EgValue[6] = {94, 281, 297, 512, 936, 0};

// clang-format off
constexpr int MgPawn[64] = {
      0,   0,   0,   0,   0,   0,  0,   0,
     98, 134,  61,  95,  68, 126, 34, -11,
     -6,   7,  26,  31,  65,  56, 25, -20,
    -14,  13,   6,  21,  23,  12, 17, -23,
    -27,  -2,  -5,  12,  17,   6, 10, -25,
    -26,  -4,  -4, -10,   3,   3, 33, -12,
    -35,  -1, -20, -23, -15,  24, 38, -22,
      0,   0,   0,   0,   0,   0,  0,   0};
constexpr int EgPawn[64] = {
      0,   0,   0,   0,   0,   0,   0,   0,
    178, 173, 158, 134, 147, 132, 165, 187,
     94, 100,  85,  67,  56,  53,  82,  84,
     32,  24,  13,   5,  -2,   4,  17,  17,
     13,   9,  -3,  -7,  -7,  -8,   3,  -1,
      4,   7,  -6,   1,   0,  -5,  -1,  -8,
     13,   8,   8,  10,  13,   0,   2,  -7,
      0,   0,   0,   0,   0,   0,   0,   0};
constexpr int MgKnight[64] = {
    -167, -89, -34, -49,  61, -97, -15, -107,
     -73, -41,  72,  36,  23,  62,   7,  -17,
     -47,  60,  37,  65,  84, 129,  73,   44,
      -9,  17,  19,  53,  37,  69,  18,   22,
     -13,   4,  16,  13,  28,  19,  21,   -8,
     -23,  -9,  12,  10,  19,  17,  25,  -16,
     -29, -53, -12,  -3,  -1,  18, -14,  -19,
    -105, -21, -58, -33, -17, -28, -19,  -23};
constexpr int EgKnight[64] = {
    -58, -38, -13, -28, -31, -27, -63, -99,
    -25,  -8, -25,  -2,  -9, -25, -24, -52,
    -24, -20,  10,   9,  -1,  -9, -19, -41,
    -17,   3,  22,  22,  22,  11,   8, -18,
    -18,  -6,  16,  25,  16,  17,   4, -18,
    -23,  -3,  -1,  15,  10,  -3, -20, -22,
    -42, -20, -10,  -5,  -2, -20, -23, -44,
    -29, -51, -23, -15, -22, -18, -50, -64};
constexpr int MgBishop[64] = {
    -29,   4, -82, -37, -25, -42,   7,  -8,
    -26,  16, -18, -13,  30,  59,  18, -47,
    -16,  37,  43,  40,  35,  50,  37,  -2,
     -4,   5,  19,  50,  37,  37,   7,  -2,
     -6,  13,  13,  26,  34,  12,  10,   4,
      0,  15,  15,  15,  14,  27,  18,  10,
      4,  15,  16,   0,   7,  21,  33,   1,
    -33,  -3, -14, -21, -13, -12, -39, -21};
constexpr int EgBishop[64] = {
    -14, -21, -11,  -8, -7,  -9, -17, -24,
     -8,  -4,   7, -12, -3, -13,  -4, -14,
      2,  -8,   0,  -1, -2,   6,   0,   4,
     -3,   9,  12,   9, 14,  10,   3,   2,
     -6,   3,  13,  19,  7,  10,  -3,  -9,
    -12,  -3,   8,  10, 13,   3,  -7, -15,
    -14, -18,  -7,  -1,  4,  -9, -15, -27,
    -23,  -9, -23,  -5, -9, -16,  -5, -17};
constexpr int MgRook[64] = {
     32,  42,  32,  51, 63,  9,  31,  43,
     27,  32,  58,  62, 80, 67,  26,  44,
     -5,  19,  26,  36, 17, 45,  61,  16,
    -24, -11,   7,  26, 24, 35,  -8, -20,
    -36, -26, -12,  -1,  9, -7,   6, -23,
    -45, -25, -16, -17,  3,  0,  -5, -33,
    -44, -16, -20,  -9, -1, 11,  -6, -71,
    -19, -13,   1,  17, 16,  7, -37, -26};
constexpr int EgRook[64] = {
    13, 10, 18, 15, 12,  12,   8,   5,
    11, 13, 13, 11, -3,   3,   8,   3,
     7,  7,  7,  5,  4,  -3,  -5,  -3,
     4,  3, 13,  1,  2,   1,  -1,   2,
     3,  5,  8,  4, -5,  -6,  -8, -11,
    -4,  0, -5, -1, -7, -12,  -8, -16,
    -6, -6,  0,  2, -9,  -9, -11,  -3,
    -9,  2,  3, -1, -5, -13,   4, -20};
constexpr int MgQueen[64] = {
    -28,   0,  29,  12,  59,  44,  43,  45,
    -24, -39,  -5,   1, -16,  57,  28,  54,
    -13, -17,   7,   8,  29,  56,  47,  57,
    -27, -27, -16, -16,  -1,  17,  -2,   1,
     -9, -26,  -9, -10,  -2,  -4,   3,  -3,
    -14,   2, -11,  -2,  -5,   2,  14,   5,
    -35,  -8,  11,   2,   8,  15,  -3,   1,
     -1, -18,  -9,  10, -15, -25, -31, -50};
constexpr int EgQueen[64] = {
     -9,  22,  22,  27,  27,  19,  10,  20,
    -17,  20,  32,  41,  58,  25,  30,   0,
    -20,   6,   9,  49,  47,  35,  19,   9,
      3,  22,  24,  45,  57,  40,  57,  36,
    -18,  28,  19,  47,  31,  34,  39,  23,
    -16, -27,  15,   6,   9,  17,  10,   5,
    -22, -23, -30, -16, -16, -23, -36, -32,
    -33, -28, -22, -43,  -5, -32, -20, -41};
constexpr int MgKing[64] = {
    -65,  23,  16, -15, -56, -34,   2,  13,
     29,  -1, -20,  -7,  -8,  -4, -38, -29,
     -9,  24,   2, -16, -20,   6,  22, -22,
    -17, -20, -12, -27, -30, -25, -14, -36,
    -49,  -1, -27, -39, -46, -44, -33, -51,
    -14, -14, -22, -46, -44, -30, -15, -27,
      1,   7,  -8, -64, -43, -16,   9,   8,
    -15,  36,  12, -54,   8, -28,  24,  14};
constexpr int EgKing[64] = {
    -74, -35, -18, -18, -11,  15,   4, -17,
    -12,  17,  14,  17,  17,  38,  23,  11,
     10,  17,  23,  15,  20,  45,  44,  13,
     -8,  22,  24,  27,  26,  33,  26,   3,
    -18,  -4,  21,  24,  27,  23,   9, -11,
    -19,  -3,  11,  21,  23,  16,   7,  -9,
    -27, -11,   4,  13,  14,   4,  -5, -17,
    -53, -34, -21, -11, -28, -14, -24, -43};
// clang-format on

const int* MgTables[6] = {MgPawn, MgKnight, MgBishop, MgRook, MgQueen, MgKing};
const int* EgTables[6] = {EgPawn, EgKnight, EgBishop, EgRook, EgQueen, EgKing};
constexpr int PhaseInc[6] = {0, 1, 1, 2, 4, 0};

int MgPst[PIECE_NB][SQ_NB], EgPst[PIECE_NB][SQ_NB];

// Extra terms (mg, eg)
constexpr int PassedMg[8] = {0, 5, 5, 10, 20, 35, 60, 0};
constexpr int PassedEg[8] = {0, 10, 15, 25, 45, 75, 120, 0};
constexpr int MobMg[4] = {4, 4, 2, 1};  // N B R Q per square
constexpr int MobEg[4] = {4, 4, 4, 2};
constexpr int MobBase[4] = {4, 6, 7, 13};

}  // namespace

void Eval::init() {
    for (int pt = 0; pt < 6; pt++)
        for (Square s = A1; s < SQ_NB; ++s) {
            MgPst[make_piece(WHITE, PieceType(pt))][s] = MgValue[pt] + MgTables[pt][s ^ 56];
            EgPst[make_piece(WHITE, PieceType(pt))][s] = EgValue[pt] + EgTables[pt][s ^ 56];
            MgPst[make_piece(BLACK, PieceType(pt))][s] = MgValue[pt] + MgTables[pt][s];
            EgPst[make_piece(BLACK, PieceType(pt))][s] = EgValue[pt] + EgTables[pt][s];
        }
}

static void eval_side(const Position& pos, Color c, int& mg, int& eg) {
    const Color them = ~c;
    const Bitboard occ = pos.pieces();
    const Bitboard ourPawns = pos.pieces(c, PAWN), theirPawns = pos.pieces(them, PAWN);
    const Bitboard theirPawnAtt = c == WHITE ? pawn_attacks_bb<BLACK>(theirPawns) : pawn_attacks_bb<WHITE>(theirPawns);
    const Bitboard mobArea = ~(pos.pieces(c, KING, PAWN) | theirPawnAtt);
    const Square theirKing = pos.king_sq(them);
    const Bitboard kingZone = KingAttacks[theirKing] | sq_bb(theirKing);
    int attackers = 0, attackWeight = 0;

    // Pieces
    for (int pt = KNIGHT; pt <= QUEEN; pt++) {
        Bitboard b = pos.pieces(c, PieceType(pt));
        while (b) {
            Square s = pop_lsb(b);
            Bitboard att = attacks_bb(PieceType(pt), s, occ);
            int mob = popcount(att & mobArea) - MobBase[pt - 1];
            mg += MobMg[pt - 1] * mob;
            eg += MobEg[pt - 1] * mob;
            if (att & kingZone) {
                attackers++;
                attackWeight += popcount(att & kingZone) * (pt == QUEEN ? 4 : pt == ROOK ? 3 : 2);
            }
            if (pt == ROOK) {
                Bitboard f = file_bb(file_of(s));
                if (!(f & ourPawns)) { mg += (f & theirPawns) ? 10 : 25; eg += (f & theirPawns) ? 5 : 10; }
            }
        }
    }
    if (popcount(pos.pieces(c, BISHOP)) >= 2) { mg += 30; eg += 50; }
    if (attackers >= 2 && pos.pieces(c, QUEEN)) mg += attackWeight * attackers * 2;

    // Pawn structure
    Bitboard p = ourPawns;
    while (p) {
        Square s = pop_lsb(p);
        int f = file_of(s);
        Bitboard adj = (f > 0 ? file_bb(f - 1) : 0) | (f < 7 ? file_bb(f + 1) : 0);
        if (!(adj & ourPawns)) { mg -= 10; eg -= 15; }                       // isolated
        if (more_than_one(file_bb(f) & ourPawns)) { mg -= 5; eg -= 15; }    // doubled (counted per pawn)
        // passed: no enemy pawns ahead on same/adjacent files
        Bitboard front = 0;
        int r = rank_of(s);
        for (int rr = (c == WHITE ? r + 1 : r - 1); rr >= 0 && rr < 8; rr += (c == WHITE ? 1 : -1)) front |= rank_bb(rr);
        if (!((file_bb(f) | adj) & front & theirPawns)) {
            int rr = relative_rank(c, s);
            mg += PassedMg[rr];
            eg += PassedEg[rr];
            // blocked / king proximity in endgame
            Square stop = s + pawn_push(c);
            if (pos.piece_on(stop) != NO_PIECE) eg -= PassedEg[rr] / 3;
            int dUs = std::max(std::abs(file_of(pos.king_sq(c)) - file_of(stop)), std::abs(rank_of(pos.king_sq(c)) - rank_of(stop)));
            int dThem = std::max(std::abs(file_of(theirKing) - file_of(stop)), std::abs(rank_of(theirKing) - rank_of(stop)));
            eg += (dThem * 5 - dUs * 2) * rr / 2;
        }
    }

    // King shelter: pawns in front of our king
    Square k = pos.king_sq(c);
    Bitboard shield = (KingAttacks[k] | sq_bb(k));
    shield = c == WHITE ? shield << 8 : shield >> 8;
    mg += 8 * std::min(3, popcount(shield & ourPawns | (KingAttacks[k] & ourPawns & ~rank_bb(rank_of(k)))));
}

int Eval::evaluate(const Position& pos) {
    if (NNUE::enabled()) return NNUE::evaluate(pos);
    int mg[2] = {0, 0}, eg[2] = {0, 0}, phase = 0;
    for (Square s = A1; s < SQ_NB; ++s) {
        Piece p = pos.piece_on(s);
        if (p == NO_PIECE) continue;
        mg[color_of(p)] += MgPst[p][s];
        eg[color_of(p)] += EgPst[p][s];
        phase += PhaseInc[type_of(p)];
    }
    eval_side(pos, WHITE, mg[WHITE], eg[WHITE]);
    eval_side(pos, BLACK, mg[BLACK], eg[BLACK]);
    phase = std::min(phase, 24);
    Color us = pos.side_to_move();
    int mgs = mg[us] - mg[~us], egs = eg[us] - eg[~us];
    int v = (mgs * phase + egs * (24 - phase)) / 24;

    // Scale down drawish endgames: no pawns and small material edge
    Color strong = egs > 0 ? us : ~us;
    if (!pos.pieces(strong, PAWN) && pos.non_pawn_material(strong) - pos.non_pawn_material(~strong) <= 300) v /= 4;
    return v + 15;  // tempo
}
