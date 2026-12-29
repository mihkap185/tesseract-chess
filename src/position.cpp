#include "position.h"
#include <cstring>
#include <iostream>
#include <sstream>

namespace Zobrist {
Key psq[PIECE_NB][SQ_NB];
Key castling[16];
Key ep[8];
Key side;
void init() {
    uint64_t s = 0x1234567890ABCDEFULL;
    auto rnd = [&]() { s ^= s >> 12; s ^= s << 25; s ^= s >> 27; return s * 2685821657736338717ULL; };
    for (auto& p : psq) for (auto& k : p) k = rnd();
    for (auto& k : castling) k = rnd();
    for (auto& k : ep) k = rnd();
    side = rnd();
}
}  // namespace Zobrist

static const char* PieceChars = "PNBRQKpnbrqk";

void Position::put_piece(Piece p, Square s) {
    board[s] = p;
    byType[type_of(p)] |= sq_bb(s);
    byColor[color_of(p)] |= sq_bb(s);
}
void Position::remove_piece(Square s) {
    Piece p = board[s];
    byType[type_of(p)] ^= sq_bb(s);
    byColor[color_of(p)] ^= sq_bb(s);
    board[s] = NO_PIECE;
}
void Position::move_piece(Square from, Square to) {
    Piece p = board[from];
    Bitboard ft = sq_bb(from) | sq_bb(to);
    byType[type_of(p)] ^= ft;
    byColor[color_of(p)] ^= ft;
    board[from] = NO_PIECE;
    board[to] = p;
}

void Position::set_fen(const std::string& fen) {
    for (auto& p : board) p = NO_PIECE;
    for (auto& b : byType) b = 0;
    for (auto& b : byColor) b = 0;
    states.clear();
    states.reserve(1024);
    states.push_back(StateInfo{});
    StateInfo& s = states.back();

    std::istringstream in(fen);
    std::string placement, side, castle, ep;
    int r50 = 0, full = 1;
    in >> placement >> side >> castle >> ep;
    if (!(in >> r50)) r50 = 0;
    if (!(in >> full)) full = 1;

    int r = 7, f = 0;
    for (char c : placement) {
        if (c == '/') { r--; f = 0; }
        else if (isdigit(c)) f += c - '0';
        else {
            const char* p = strchr(PieceChars, c);
            if (p && f < 8 && r >= 0) put_piece(Piece(p - PieceChars), make_sq(f, r));
            f++;
        }
    }
    stm = side == "b" ? BLACK : WHITE;
    s.castling = 0;
    for (char c : castle) {
        if (c == 'K') s.castling |= WHITE_OO;
        if (c == 'Q') s.castling |= WHITE_OOO;
        if (c == 'k') s.castling |= BLACK_OO;
        if (c == 'q') s.castling |= BLACK_OOO;
    }
    // Drop rights that don't match the board
    if (board[E1] != W_KING) s.castling &= ~(WHITE_OO | WHITE_OOO);
    if (board[H1] != W_ROOK) s.castling &= ~WHITE_OO;
    if (board[A1] != W_ROOK) s.castling &= ~WHITE_OOO;
    if (board[E8] != B_KING) s.castling &= ~(BLACK_OO | BLACK_OOO);
    if (board[H8] != B_ROOK) s.castling &= ~BLACK_OO;
    if (board[A8] != B_ROOK) s.castling &= ~BLACK_OOO;

    s.ep = SQ_NONE;
    if (ep.size() == 2 && ep[0] >= 'a' && ep[0] <= 'h' && ep[1] >= '1' && ep[1] <= '8') {
        Square e = make_sq(ep[0] - 'a', ep[1] - '1');
        // only keep if a pawn just moved past this square and can actually be captured
        const int up = pawn_push(stm);
        if (relative_rank(stm, e) == 5 && board[e] == NO_PIECE && board[e + up] == NO_PIECE &&
            board[e - up] == make_piece(~stm, PAWN) && (PawnAttacks[~stm][e] & pieces(stm, PAWN))) s.ep = e;
    }
    s.rule50 = r50;
    s.pliesFromNull = 0;
    s.captured = NO_PIECE;
    gamePly = std::max(2 * (full - 1), 0) + (stm == BLACK);

    for (auto& m : castleMask) m = ALL_CASTLING;
    castleMask[E1] &= ~(WHITE_OO | WHITE_OOO);
    castleMask[H1] &= ~WHITE_OO;
    castleMask[A1] &= ~WHITE_OOO;
    castleMask[E8] &= ~(BLACK_OO | BLACK_OOO);
    castleMask[H8] &= ~BLACK_OO;
    castleMask[A8] &= ~BLACK_OOO;

    s.key = s.pawnKey = s.nonPawnKey[0] = s.nonPawnKey[1] = 0;
    for (Square sq = A1; sq < SQ_NB; ++sq)
        if (board[sq] != NO_PIECE) {
            s.key ^= Zobrist::psq[board[sq]][sq];
            if (type_of(board[sq]) == PAWN) s.pawnKey ^= Zobrist::psq[board[sq]][sq];
            else s.nonPawnKey[color_of(board[sq])] ^= Zobrist::psq[board[sq]][sq];
        }
    s.key ^= Zobrist::castling[s.castling];
    if (s.ep != SQ_NONE) s.key ^= Zobrist::ep[file_of(s.ep)];
    if (stm == BLACK) s.key ^= Zobrist::side;
    s.checkers = attackers_to(king_sq(stm), pieces()) & pieces(~stm);
    update_pins();
    accs.clear();
    accs.reserve(1024);
    accs.resize(1);
    if (NNUE::enabled()) NNUE::refresh(*this, accs[0].acc);
    accs[0].ready = true;
}

bool Position::valid_fen(const std::string& fen) {
    std::istringstream in(fen);
    std::string placement, side;
    in >> placement >> side;
    int r = 7, f = 0, kings[2] = {0, 0};
    for (char c : placement) {
        if (c == '/') {
            if (f != 8 || --r < 0) return false;
            f = 0;
        } else if (c >= '1' && c <= '8') f += c - '0';
        else {
            if (!strchr(PieceChars, c)) return false;
            if ((c == 'P' || c == 'p') && (r == 0 || r == 7)) return false;
            kings[0] += c == 'K';
            kings[1] += c == 'k';
            f++;
        }
        if (f > 8) return false;
    }
    if (r != 0 || f != 8 || kings[0] != 1 || kings[1] != 1 || (side != "w" && side != "b")) return false;
    Position p;
    p.set_fen(placement + (side == "w" ? " b" : " w") + " - - 0 1");
    return !p.in_check();
}

std::string Position::fen() const {
    std::string f;
    for (int r = 7; r >= 0; r--) {
        int empty = 0;
        for (int fl = 0; fl < 8; fl++) {
            Piece p = board[make_sq(fl, r)];
            if (p == NO_PIECE) empty++;
            else {
                if (empty) f += char('0' + empty), empty = 0;
                f += PieceChars[p];
            }
        }
        if (empty) f += char('0' + empty);
        if (r) f += '/';
    }
    f += stm == WHITE ? " w " : " b ";
    std::string c;
    if (st().castling & WHITE_OO) c += 'K';
    if (st().castling & WHITE_OOO) c += 'Q';
    if (st().castling & BLACK_OO) c += 'k';
    if (st().castling & BLACK_OOO) c += 'q';
    f += c.empty() ? "-" : c;
    f += " " + sq_name(st().ep) + " " + std::to_string(st().rule50) + " " + std::to_string(1 + gamePly / 2);
    return f;
}

void Position::print() const {
    for (int r = 7; r >= 0; r--) {
        std::cout << " " << r + 1 << " ";
        for (int f = 0; f < 8; f++) {
            Piece p = board[make_sq(f, r)];
            std::cout << (p == NO_PIECE ? '.' : PieceChars[p]) << ' ';
        }
        std::cout << "\n";
    }
    std::cout << "   a b c d e f g h\n\nFen: " << fen() << "\nKey: " << std::hex << key() << std::dec << "\n";
}

Bitboard Position::attackers_to(Square s, Bitboard occ) const {
    return (PawnAttacks[BLACK][s] & pieces(WHITE, PAWN)) | (PawnAttacks[WHITE][s] & pieces(BLACK, PAWN)) |
           (KnightAttacks[s] & byType[KNIGHT]) | (KingAttacks[s] & byType[KING]) |
           (bishop_attacks(s, occ) & (byType[BISHOP] | byType[QUEEN])) |
           (rook_attacks(s, occ) & (byType[ROOK] | byType[QUEEN]));
}

bool Position::attacked_by(Color c, Square s, Bitboard occ) const {
    const Bitboard them = byColor[c];
    return (PawnAttacks[~c][s] & byType[PAWN] & them) || (KnightAttacks[s] & byType[KNIGHT] & them) ||
           (KingAttacks[s] & byType[KING] & them) ||
           (bishop_attacks(s, occ) & (byType[BISHOP] | byType[QUEEN]) & them) ||
           (rook_attacks(s, occ) & (byType[ROOK] | byType[QUEEN]) & them);
}

void Position::update_pins() {
    StateInfo& s = states.back();
    Square ksq = king_sq(stm);
    Bitboard them = pieces(~stm);
    Bitboard snipers = ((rook_attacks(ksq, 0) & pieces(ROOK, QUEEN)) | (bishop_attacks(ksq, 0) & pieces(BISHOP, QUEEN))) & them;
    Bitboard occ = pieces() ^ snipers;
    s.blockers = 0;
    s.pinners = 0;
    while (snipers) {
        Square sn = pop_lsb(snipers);
        Bitboard b = BetweenBB[ksq][sn] & ~sq_bb(sn) & occ;
        if (b && !more_than_one(b)) {
            s.blockers |= b;
            if (b & pieces(stm)) s.pinners |= sq_bb(sn);
        }
    }
}

void Position::make_move(Move m) {
    states.push_back(states.back());
    StateInfo& s = states.back();
    gamePly++;
    s.rule50++;
    s.pliesFromNull++;
    s.captured = NO_PIECE;

    const Color us = stm, them = ~us;
    const Square from = m.from(), to = m.to();
    const Piece pc = board[from];
    const PieceType pt = type_of(pc);
    Key k = s.key ^ Zobrist::side;
    Piece addP[2], subP[2];
    Square addS[2], subS[2];
    int nadd = 0, nsub = 0;

    if (s.ep != SQ_NONE) { k ^= Zobrist::ep[file_of(s.ep)]; s.ep = SQ_NONE; }

    if (m.is_castle()) {
        Square rf, rt;
        if (m.flag() == KING_CASTLE) { rf = relative_sq(us, H1); rt = relative_sq(us, F1); }
        else { rf = relative_sq(us, A1); rt = relative_sq(us, D1); }
        Piece rook = board[rf];
        move_piece(rf, rt);
        k ^= Zobrist::psq[rook][rf] ^ Zobrist::psq[rook][rt];
        addP[nadd] = rook; addS[nadd++] = rt;
        subP[nsub] = rook; subS[nsub++] = rf;
    } else if (m.is_capture()) {
        Square cs = m.is_ep() ? to - pawn_push(us) : to;
        Piece cap = board[cs];
        subP[nsub] = cap; subS[nsub++] = cs;
#ifdef KDEBUG
        if (cap == NO_PIECE || type_of(cap) == KING) { states.pop_back(); std::cerr << "BAD MOVE " << move_to_uci(m) << " flag " << m.flag() << " in " << fen() << std::endl; abort(); }
#endif
        s.captured = cap;
        remove_piece(cs);
        k ^= Zobrist::psq[cap][cs];
        if (type_of(cap) == PAWN) s.pawnKey ^= Zobrist::psq[cap][cs];
        s.rule50 = 0;
    }

    move_piece(from, to);
    k ^= Zobrist::psq[pc][from] ^ Zobrist::psq[pc][to];
    subP[nsub] = pc; subS[nsub++] = from;
    addP[nadd] = m.is_promo() ? make_piece(us, m.promo_type()) : pc; addS[nadd++] = to;

    if (pt == PAWN) {
        s.rule50 = 0;
        s.pawnKey ^= Zobrist::psq[pc][from];
        if (m.is_promo()) {
            Piece promo = make_piece(us, m.promo_type());
            remove_piece(to);
            put_piece(promo, to);
            k ^= Zobrist::psq[pc][to] ^ Zobrist::psq[promo][to];
        } else {
            s.pawnKey ^= Zobrist::psq[pc][to];
            if (m.flag() == DOUBLE_PUSH) {
                Square e = from + pawn_push(us);
                if (PawnAttacks[us][e] & pieces(them, PAWN)) { s.ep = e; k ^= Zobrist::ep[file_of(e)]; }
            }
        }
    }

    int newCastle = s.castling & castleMask[from] & castleMask[to];
    if (newCastle != s.castling) {
        k ^= Zobrist::castling[s.castling] ^ Zobrist::castling[newCastle];
        s.castling = newCastle;
    }
    s.key = k;
    for (int i = 0; i < nadd; i++)
        if (type_of(addP[i]) != PAWN) s.nonPawnKey[color_of(addP[i])] ^= Zobrist::psq[addP[i]][addS[i]];
    for (int i = 0; i < nsub; i++)
        if (type_of(subP[i]) != PAWN) s.nonPawnKey[color_of(subP[i])] ^= Zobrist::psq[subP[i]][subS[i]];
    stm = them;
    s.checkers = attackers_to(king_sq(them), pieces()) & pieces(us);
    update_pins();
    if (NNUE::enabled()) {
        accs.emplace_back();
        AccEntry& a = accs.back();
        a.nadd = nadd; a.nsub = nsub;
        for (int i = 0; i < nadd; i++) { a.addP[i] = addP[i]; a.addS[i] = addS[i]; }
        for (int i = 0; i < nsub; i++) { a.subP[i] = subP[i]; a.subS[i] = subS[i]; }
        a.ready = false;
        if (NNUE::KB > 1) accumulator();  // king buckets need the board as it is now
    }
}

void Position::unmake_move(Move m) {
    stm = ~stm;
    const Color us = stm;
    const Square from = m.from(), to = m.to();
    const StateInfo& s = states.back();

    if (m.is_promo()) {
        remove_piece(to);
        put_piece(make_piece(us, PAWN), to);
    }
    move_piece(to, from);
    if (m.is_castle()) {
        Square rf, rt;
        if (m.flag() == KING_CASTLE) { rf = relative_sq(us, H1); rt = relative_sq(us, F1); }
        else { rf = relative_sq(us, A1); rt = relative_sq(us, D1); }
        move_piece(rt, rf);
    } else if (s.captured != NO_PIECE) {
        Square cs = m.is_ep() ? to - pawn_push(us) : to;
        put_piece(s.captured, cs);
    }
    states.pop_back();
    if (NNUE::enabled()) accs.pop_back();
    gamePly--;
}

void Position::make_null() {
    states.push_back(states.back());
    StateInfo& s = states.back();
    gamePly++;
    s.rule50++;
    s.pliesFromNull = 0;
    s.captured = NO_PIECE;
    if (s.ep != SQ_NONE) { s.key ^= Zobrist::ep[file_of(s.ep)]; s.ep = SQ_NONE; }
    s.key ^= Zobrist::side;
    stm = ~stm;
    s.checkers = 0;
    update_pins();
    if (NNUE::enabled()) {
        accs.emplace_back();
        accs.back().nadd = accs.back().nsub = 0;
        accs.back().ready = false;
        if (NNUE::KB > 1) accumulator();
    }
}

void Position::unmake_null() {
    stm = ~stm;
    states.pop_back();
    if (NNUE::enabled()) accs.pop_back();
    gamePly--;
}

const NNUE::Accumulator& Position::accumulator() const {
    size_t i = accs.size() - 1;
    while (!accs[i].ready) i--;
    for (; i + 1 < accs.size(); i++) {
        AccEntry& a = accs[i + 1];
        NNUE::update(*this, accs[i].acc, a.acc, a.nadd, a.addP, a.addS, a.nsub, a.subP, a.subS);
        a.ready = true;
    }
    return accs.back().acc;
}

Key Position::key_after(Move m) const {
    Piece pc = board[m.from()];
    Key k = st().key ^ Zobrist::side ^ Zobrist::psq[pc][m.from()] ^ Zobrist::psq[pc][m.to()];
    if (board[m.to()] != NO_PIECE) k ^= Zobrist::psq[board[m.to()]][m.to()];
    return k;
}

// ---------------- Move generation ----------------

template <Color Us>
void Position::gen(MoveList& list, GenType type) const {
    constexpr Color Them = ~Us;
    constexpr int Up = Us == WHITE ? 8 : -8;
    constexpr Bitboard Rank7 = Us == WHITE ? rank_bb(6) : rank_bb(1);
    constexpr Bitboard Rank3 = Us == WHITE ? rank_bb(2) : rank_bb(5);

    const Bitboard occ = pieces();
    const Bitboard enemies = pieces(Them);
    const Bitboard empty = ~occ;
    const Square ksq = king_sq(Us);
    const Bitboard chk = checkers();

    Bitboard target = ~pieces(Us);  // evasion target
    if (chk) {
        // King moves always allowed
        Bitboard kb = KingAttacks[ksq] & ~pieces(Us);
        if (type == GEN_NOISY) kb &= enemies;
        else if (type == GEN_QUIET) kb &= empty;
        while (kb) { Square t = pop_lsb(kb); list.add(Move(ksq, t, board[t] != NO_PIECE ? CAPTURE : QUIET)); }
        if (more_than_one(chk)) return;
        target = BetweenBB[ksq][lsb(chk)];
    }
    Bitboard capTarget = enemies & target;
    Bitboard quietTarget = empty & target;

    // ---- Pawns ----
    Bitboard pawns = pieces(Us, PAWN);
    Bitboard p7 = pawns & Rank7, pn7 = pawns & ~Rank7;

    if (type != GEN_NOISY) {
        Bitboard b1 = shift<Up>(pn7) & empty;
        Bitboard b2 = shift<Up>(b1 & Rank3) & empty & target;
        b1 &= target;
        while (b1) { Square t = pop_lsb(b1); list.add(Move(t - Up, t, QUIET)); }
        while (b2) { Square t = pop_lsb(b2); list.add(Move(t - 2 * Up, t, DOUBLE_PUSH)); }
    }
    // promotions (all generated in NOISY, also queen; underpromos in noisy too for simplicity)
    if (p7 && type != GEN_QUIET) {
        constexpr int L = Us == WHITE ? 7 : -9, R = Us == WHITE ? 9 : -7;
        Bitboard pl = shift<L>(p7) & capTarget, pr = shift<R>(p7) & capTarget, pu = shift<Up>(p7) & empty & target;
        while (pl) { Square t = pop_lsb(pl); for (int f = PC_QUEEN; f >= PC_KNIGHT; f--) list.add(Move(t - L, t, f)); }
        while (pr) { Square t = pop_lsb(pr); for (int f = PC_QUEEN; f >= PC_KNIGHT; f--) list.add(Move(t - R, t, f)); }
        while (pu) { Square t = pop_lsb(pu); for (int f = PR_QUEEN; f >= PR_KNIGHT; f--) list.add(Move(t - Up, t, f)); }
    }
    if (type != GEN_QUIET) {
        constexpr int L = Us == WHITE ? 7 : -9, R = Us == WHITE ? 9 : -7;
        Bitboard cl = shift<L>(pn7) & capTarget, cr = shift<R>(pn7) & capTarget;
        while (cl) { Square t = pop_lsb(cl); list.add(Move(t - L, t, CAPTURE)); }
        while (cr) { Square t = pop_lsb(cr); list.add(Move(t - R, t, CAPTURE)); }
        Square ep = ep_square();
        if (ep != SQ_NONE) {
            // In check, ep only helps if the checker is the pawn that just moved
            // (or the ep square blocks; with a pawn double-push check this is impossible).
            if (!chk || (chk & sq_bb(ep - Up)) || (target & sq_bb(ep))) {
                Bitboard b = PawnAttacks[Them][ep] & pn7;
                while (b) list.add(Move(pop_lsb(b), ep, EP_CAPTURE));
            }
        }
    }

    // ---- Pieces ----
    Bitboard tgt = type == GEN_NOISY ? capTarget : type == GEN_QUIET ? quietTarget : (capTarget | quietTarget);
    for (PieceType pt : {KNIGHT, BISHOP, ROOK, QUEEN}) {
        Bitboard bb = pieces(Us, pt);
        while (bb) {
            Square f = pop_lsb(bb);
            Bitboard a = attacks_bb(pt, f, occ) & tgt;
            while (a) { Square t = pop_lsb(a); list.add(Move(f, t, board[t] != NO_PIECE ? CAPTURE : QUIET)); }
        }
    }
    if (!chk) {
        Bitboard kt = type == GEN_NOISY ? enemies : type == GEN_QUIET ? empty : ~pieces(Us);
        Bitboard a = KingAttacks[ksq] & kt;
        while (a) { Square t = pop_lsb(a); list.add(Move(ksq, t, board[t] != NO_PIECE ? CAPTURE : QUIET)); }
        if (type != GEN_NOISY) {
            int cr = castling_rights();
            if (Us == WHITE) {
                if ((cr & WHITE_OO) && !(occ & (sq_bb(F1) | sq_bb(G1))) && !attacked_by(BLACK, F1, occ) && !attacked_by(BLACK, G1, occ))
                    list.add(Move(E1, G1, KING_CASTLE));
                if ((cr & WHITE_OOO) && !(occ & (sq_bb(D1) | sq_bb(C1) | sq_bb(B1))) && !attacked_by(BLACK, D1, occ) && !attacked_by(BLACK, C1, occ))
                    list.add(Move(E1, C1, QUEEN_CASTLE));
            } else {
                if ((cr & BLACK_OO) && !(occ & (sq_bb(F8) | sq_bb(G8))) && !attacked_by(WHITE, F8, occ) && !attacked_by(WHITE, G8, occ))
                    list.add(Move(E8, G8, KING_CASTLE));
                if ((cr & BLACK_OOO) && !(occ & (sq_bb(D8) | sq_bb(C8) | sq_bb(B8))) && !attacked_by(WHITE, D8, occ) && !attacked_by(WHITE, C8, occ))
                    list.add(Move(E8, C8, QUEEN_CASTLE));
            }
        }
    }
}

void Position::generate(MoveList& list, GenType type) const {
    if (stm == WHITE) gen<WHITE>(list, type);
    else gen<BLACK>(list, type);
}

void Position::legal_moves(MoveList& list) {
    MoveList all;
    generate(all, GEN_ALL);
    list.size = 0;
    for (Move m : all) if (is_legal(m)) list.add(m);
}

bool Position::is_legal(Move m) const {
    const Color us = stm;
    const Square from = m.from(), to = m.to();
    const Square ksq = king_sq(us);
    if (m.is_ep()) {
        Square cs = to - pawn_push(us);
        Bitboard occ = (pieces() ^ sq_bb(from) ^ sq_bb(cs)) | sq_bb(to);
        return !(rook_attacks(ksq, occ) & pieces(~us, ROOK, QUEEN)) && !(bishop_attacks(ksq, occ) & pieces(~us, BISHOP, QUEEN));
    }
    if (from == ksq) {
        if (m.is_castle()) return true;  // checked during generation
        return !attacked_by(~us, to, pieces() ^ sq_bb(from));
    }
    return !(st().blockers & sq_bb(from)) || aligned(from, to, ksq);
}

bool Position::is_pseudo_legal(Move m) const {
    if (!m || m == Move::null() || m.flag() == 6 || m.flag() == 7) return false;
    const Color us = stm;
    const Square from = m.from(), to = m.to();
    const Piece pc = board[from];
    if (pc == NO_PIECE || color_of(pc) != us) return false;
    if (pieces(us) & sq_bb(to)) return false;
    const PieceType pt = type_of(pc);
    const int flag = m.flag();
    const Bitboard occ = pieces();

    if (m.is_castle()) {
        if (pt != KING || from != relative_sq(us, E1) || checkers()) return false;
        if (flag == KING_CASTLE) {
            if (to != relative_sq(us, G1) || !(castling_rights() & (us == WHITE ? WHITE_OO : BLACK_OO))) return false;
            if (occ & (sq_bb(relative_sq(us, F1)) | sq_bb(relative_sq(us, G1)))) return false;
            return !attacked_by(~us, relative_sq(us, F1), occ) && !attacked_by(~us, relative_sq(us, G1), occ);
        } else {
            if (to != relative_sq(us, C1) || !(castling_rights() & (us == WHITE ? WHITE_OOO : BLACK_OOO))) return false;
            if (occ & (sq_bb(relative_sq(us, D1)) | sq_bb(relative_sq(us, C1)) | sq_bb(relative_sq(us, B1)))) return false;
            return !attacked_by(~us, relative_sq(us, D1), occ) && !attacked_by(~us, relative_sq(us, C1), occ);
        }
    }

    const bool targetEnemy = board[to] != NO_PIECE;
    if (m.is_ep()) {
        if (pt != PAWN || to != ep_square() || !(PawnAttacks[us][from] & sq_bb(to))) return false;
        if (checkers() && !(checkers() & sq_bb(to - pawn_push(us)))) {
            if (more_than_one(checkers()) || !(BetweenBB[king_sq(us)][lsb(checkers())] & sq_bb(to))) return false;
        }
        return true;
    }
    if (m.is_capture() != targetEnemy) return false;

    if (pt == PAWN) {
        bool promoRank = relative_rank(us, to) == 7;
        if (promoRank != m.is_promo()) return false;
        if (m.is_capture()) {
            if (!(PawnAttacks[us][from] & sq_bb(to))) return false;
        } else if (flag == DOUBLE_PUSH) {
            if (relative_rank(us, from) != 1 || to != from + 2 * pawn_push(us) || (occ & sq_bb(from + pawn_push(us)))) return false;
        } else {
            if (to != from + pawn_push(us)) return false;
        }
    } else {
        if (m.is_promo() || flag == DOUBLE_PUSH) return false;
        if (!(attacks_bb(pt, from, occ) & sq_bb(to))) return false;
    }

    if (checkers()) {
        if (pt != KING) {
            if (more_than_one(checkers())) return false;
            if (!(BetweenBB[king_sq(us)][lsb(checkers())] & sq_bb(to))) return false;
        }
    }
    return true;
}

Move Position::parse_uci(const std::string& s) {
    MoveList list;
    legal_moves(list);
    for (Move m : list) if (move_to_uci(m) == s) return m;
    return Move::none();
}

// ---------------- SEE ----------------
bool Position::see_ge(Move m, int threshold) const {
    if (m.is_castle() || m.is_ep() || m.is_promo()) return 0 >= threshold;
    Square from = m.from(), to = m.to();
    int swap = (board[to] == NO_PIECE ? 0 : SEEValue[type_of(board[to])]) - threshold;
    if (swap < 0) return false;
    swap = SEEValue[type_of(board[from])] - swap;
    if (swap <= 0) return true;

    Bitboard occ = pieces() ^ sq_bb(from) ^ sq_bb(to);
    Color side = stm;
    Bitboard attackers = attackers_to(to, occ);
    Bitboard bq = pieces(BISHOP, QUEEN), rq = pieces(ROOK, QUEEN);
    int res = 1;
    while (true) {
        side = ~side;
        attackers &= occ;
        Bitboard my = attackers & pieces(side);
        if (!my) break;
        res ^= 1;
        Bitboard b;
        if ((b = my & pieces(PAWN))) {
            if ((swap = SEEValue[PAWN] - swap) < res) break;
            occ ^= sq_bb(lsb(b));
            attackers |= bishop_attacks(to, occ) & bq;
        } else if ((b = my & pieces(KNIGHT))) {
            if ((swap = SEEValue[KNIGHT] - swap) < res) break;
            occ ^= sq_bb(lsb(b));
        } else if ((b = my & pieces(BISHOP))) {
            if ((swap = SEEValue[BISHOP] - swap) < res) break;
            occ ^= sq_bb(lsb(b));
            attackers |= bishop_attacks(to, occ) & bq;
        } else if ((b = my & pieces(ROOK))) {
            if ((swap = SEEValue[ROOK] - swap) < res) break;
            occ ^= sq_bb(lsb(b));
            attackers |= rook_attacks(to, occ) & rq;
        } else if ((b = my & pieces(QUEEN))) {
            if ((swap = SEEValue[QUEEN] - swap) < res) break;
            occ ^= sq_bb(lsb(b));
            attackers |= (bishop_attacks(to, occ) & bq) | (rook_attacks(to, occ) & rq);
        } else {  // king
            return (attackers & ~pieces(side)) ? res ^ 1 : res;
        }
    }
    return bool(res);
}

// ---------------- Draws ----------------
bool Position::is_repetition(int ply) const {
    const StateInfo& cur = states.back();
    int end = std::min(cur.rule50, cur.pliesFromNull);
    int n = (int)states.size() - 1;
    int count = 0;
    for (int i = 4; i <= end; i += 2) {
        if (n - i < 0) break;
        if (states[n - i].key == cur.key) {
            // repetition inside the search tree counts after one occurrence; before root needs two
            if (i < ply) return true;
            if (++count >= 2) return true;
        }
    }
    return false;
}

bool Position::insufficient_material() const {
    if (pieces(PAWN, ROOK) || pieces(QUEEN)) return false;
    int minors = popcount(pieces(KNIGHT, BISHOP));
    if (minors <= 1) return true;
    // K+B vs K+B with same-colour bishops etc. are rare; keep it simple
    if (!pieces(KNIGHT) && minors == 2 && popcount(pieces(WHITE, BISHOP)) == 1) {
        constexpr Bitboard DARK = 0xAA55AA55AA55AA55ULL;
        Bitboard b = pieces(BISHOP);
        return !(b & DARK) || !(b & ~DARK);
    }
    return false;
}

bool Position::is_draw(int ply) const {
    if (st().rule50 >= 100) {
        if (!checkers()) return true;
        MoveList l;
        const_cast<Position*>(this)->legal_moves(l);
        return l.size > 0;
    }
    return is_repetition(ply) || insufficient_material();
}

int Position::non_pawn_material(Color c) const {
    return 300 * popcount(pieces(c, KNIGHT)) + 300 * popcount(pieces(c, BISHOP)) +
           500 * popcount(pieces(c, ROOK)) + 900 * popcount(pieces(c, QUEEN));
}
