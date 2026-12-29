#include "search.h"
#include "eval.h"
#include "tt.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <iostream>
#include <sstream>
#include <functional>
#include <pthread.h>

namespace Search {
std::atomic<bool> stop{false};
Limits limits;
int moveOverhead = 30;
int evalNoise = 0;
int skillLevel = 0;
uint64_t noiseSeed = 0x9E3779B97F4A7C15ULL;
int multiPV = 1;
bool silent = false;
}  // namespace Search

using namespace Search;

namespace {

using Clock = std::chrono::steady_clock;
Clock::time_point startTime;
int64_t softLimit = 0, hardLimit = 0;  // ms; 0 = none
std::atomic<bool> pondering{false}, stopOnHit{false};  // stopOnHit: enough thought already, answer as soon as the guess proves right
std::vector<std::unique_ptr<SearchThread>> threads;
struct Worker { pthread_t t; bool live = false; };
std::vector<Worker> workers;
std::vector<std::function<void()>> jobs;

void* run_job(void* arg) { (*static_cast<std::function<void()>*>(arg))(); return nullptr; }
int Reductions[2][64][64];  // [quiet][depth][moveCount]

int64_t elapsed_ms() { return std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - startTime).count(); }

// ---- Tunable parameters ----
struct Params {
    int rfpMargin = 63, rfpDepth = 6;
    int razorMargin = 300;
    int nmpBase = 6, nmpDiv = 4, nmpEvalDiv = 185;
    int lmpBase = 4;
    int futBase = 93, futMul = 128, futDepth = 8;
    int seeQuiet = 61, seeNoisy = 18;
    int histPrune = 3936;
    int seDepth = 6;
    int qsFutility = 169;
    int histBonusMul = 239, histBonusMax = 2720;
    int aspDelta = 12;
    int lmrQBase = 67, lmrQDiv = 295, lmrNBase = 12, lmrNDiv = 292;
    int softPct = 86, hardMul = 321;
    int npCorrW = 65;   // weight of non-pawn correction (x/128 each); 0 disables
    int tmScore = 8;    // more time when the score is falling (per mille per cp)
    int pawnHistW = 63;  // weight of the pawn-structure history (x/128)
    int priorBonus = 109; // reward for the opponent's quiet move after a fail low (x/128 of the usual bonus)
    // 1.2 ideas, 0 = off (threatOrd, threatHist and seTriple won their tests; the rest did not)
    int hind = 0;        // adjust depth when the parent's reduction looks wrong in hindsight
    int alphaRed = 0;    // reduce the remaining moves by this much once one has raised alpha
    int softFail = 0;    // pull fail-high scores toward beta
    int qsSoft = 0;      // the same in quiescence search
    int corrLmr = 0;     // reduce less where the eval needed a big correction
    int postLmr = 0;     // continuation history from the re-search after a reduction (x/128)
    int noisyPv = 0;     // also reduce late captures at ttPv nodes
    int oppWorse = 0;    // smaller reverse futility margin when the opponent's eval is dropping
    int checkOrd = 0;    // order safe quiet checks earlier
    int threatOrd = 4144;   // order moves out of (into) attacks by weaker pieces earlier (later)
    int threatHist = 1;  // split quiet history by whether from/to squares are attacked
    int seTriple = 68;    // triple extension margin
    int r50 = 0;         // shrink the eval as the 50-move counter grows
    int rfpTtPv = 0;     // no reverse futility at ttPv nodes
    // constants of the search, exposed for tuning
    int seMul = 2, seDouble = 15, malusPct = 100;
    int lmrPv = 1018, lmrTtPv = 1270, lmrCut = 1201, lmrTtCap = 931, lmrCheck = 934, lmrSpecial = 1102, lmrCutoffs = 907;
    // 1.3 ideas, 0 = off (partial, ttCutN, bonusOver, swing are on: +3.8 +- 11 together over 2000 games)
    int partial = 1;     // when time runs out, use a better move found in the unfinished iteration
    int lowPly = 0;      // weight of the history of quiet moves near the root (x/128)
    int ttCutN = 1;      // no TT cutoff when its result contradicts the expected node type
    int smallPc = 0;     // cut when the TT score is already this far above beta
    int bonusOver = 80;   // bigger history bonus when beta is beaten by this much
    int capFut = 0;      // futility pruning for captures (margin)
    int swing = 1;       // no eval-swing history from singular searches
    int vote = 0;        // several threads: the best result wins, not the first thread's
    int lmrHistQ = 8592, lmrHistN = 5776, pcMargin = 210, pcImp = 49, nmpStatic = 186, qsSee = 77, deeper = 34;
} P;

#define TUNE_LIST(X) X(rfpMargin) X(rfpDepth) X(razorMargin) X(nmpBase) X(nmpDiv) X(nmpEvalDiv) X(lmpBase) \
    X(futBase) X(futMul) X(futDepth) X(seeQuiet) X(seeNoisy) X(histPrune) X(seDepth) X(qsFutility) \
    X(histBonusMul) X(histBonusMax) X(aspDelta) X(lmrQBase) X(lmrQDiv) X(lmrNBase) X(lmrNDiv) X(softPct) X(hardMul) X(npCorrW) \
    X(tmScore) X(pawnHistW) X(priorBonus) \
    X(hind) X(alphaRed) X(softFail) X(qsSoft) X(corrLmr) X(postLmr) X(noisyPv) X(oppWorse) X(checkOrd) X(threatOrd) \
    X(threatHist) X(seTriple) X(r50) X(rfpTtPv) X(seMul) X(seDouble) X(malusPct) X(lmrPv) X(lmrTtPv) X(lmrCut) X(lmrTtCap) \
    X(lmrCheck) X(lmrSpecial) X(lmrCutoffs) X(lmrHistQ) X(lmrHistN) X(pcMargin) X(pcImp) X(nmpStatic) X(qsSee) X(deeper) \
    X(partial) X(lowPly) X(ttCutN) X(smallPc) X(bonusOver) X(capFut) X(swing) X(vote)

void init_reductions() {
    for (int q = 0; q < 2; q++)
        for (int d = 1; d < 64; d++)
            for (int m = 1; m < 64; m++)
                Reductions[q][d][m] = int(1024 * (q ? P.lmrQBase / 100.0 + std::log(d) * std::log(m) / (P.lmrQDiv / 100.0)
                                                    : P.lmrNBase / 100.0 + std::log(d) * std::log(m) / (P.lmrNDiv / 100.0)));
}

int history_bonus(int depth) { return std::min(P.histBonusMul * depth - 250, P.histBonusMax); }

void update_entry(int16_t& e, int bonus) {
    bonus = std::clamp(bonus, -16384, 16384);
    e += bonus - e * std::abs(bonus) / 16384;
}

// All squares attacked by one side
Bitboard attack_map(const Position& pos, Color c) {
    const Bitboard occ = pos.pieces(), pawns = pos.pieces(c, PAWN);
    Bitboard a = (c == WHITE ? pawn_attacks_bb<WHITE>(pawns) : pawn_attacks_bb<BLACK>(pawns)) | KingAttacks[pos.king_sq(c)];
    for (Bitboard b = pos.pieces(c, KNIGHT); b;) a |= KnightAttacks[pop_lsb(b)];
    for (Bitboard b = pos.pieces(c, BISHOP, QUEEN); b;) a |= bishop_attacks(pop_lsb(b), occ);
    for (Bitboard b = pos.pieces(c, ROOK, QUEEN); b;) a |= rook_attacks(pop_lsb(b), occ);
    return a;
}

// Quiet history slot: from/to, plus whether each is attacked by the other side (threatHist)
int hist_index(const Stack* ss, Move m) {
    int i = m.from() | (m.to() << 6);
    if (P.threatHist) i |= int(ss->threats >> m.from() & 1) << 12 | int(ss->threats >> m.to() & 1) << 13;
    return i;
}

// ---------------- Move picker ----------------
enum Stage { ST_TT, ST_GEN_NOISY, ST_GOOD_NOISY, ST_KILLER1, ST_KILLER2, ST_COUNTER, ST_GEN_QUIET, ST_QUIET, ST_BAD_NOISY,
             ST_EVASION_TT, ST_GEN_EVASION, ST_EVASION,
             ST_QS_TT, ST_QS_GEN, ST_QS_NOISY, ST_DONE };

constexpr int PieceValue[7] = {100, 320, 330, 500, 950, 0, 0};

struct MovePicker {
    const Position& pos;
    const SearchThread& th;
    Stack* ss;
    Move ttMove, killer1, killer2, counter;
    int stage;
    bool skipQuiets = false;
    union { Move moves[256]; };  // left unset, like in MoveList
    int scores[256];
    int cur = 0, end = 0;
    union { Move bad[256]; };
    int badCount = 0, badCur = 0;

    MovePicker(const Position& p, const SearchThread& t, Stack* s, Move tt, bool qs)
        : pos(p), th(t), ss(s), ttMove(tt) {
        if (pos.in_check()) stage = ST_EVASION_TT;
        else stage = qs ? ST_QS_TT : ST_TT;
        if (!(ttMove && pos.is_pseudo_legal(ttMove) && (!qs || pos.in_check() || ttMove.is_tactical()))) ttMove = Move::none();
        killer1 = ss->killers[0];
        killer2 = ss->killers[1];
        Move prev = (ss - 1)->move;
        counter = (prev && prev != Move::null()) ? th.counterMoves[(ss - 1)->piece][prev.to()] : Move::none();
        if (counter == killer1 || counter == killer2) counter = Move::none();
    }

    int noisy_score(Move m) const {
        PieceType victim = m.is_ep() ? PAWN : type_of(pos.piece_on(m.to()));
        if (pos.piece_on(m.to()) == NO_PIECE && !m.is_ep()) victim = NO_PT;
        int s = (victim == NO_PT ? 0 : PieceValue[victim] * 16);
        if (m.is_promo()) s += m.promo_type() == QUEEN ? 15000 : -5000;
        s += th.captHist[pos.moved_piece(m)][m.to()][victim == NO_PT ? 0 : victim];
        return s;
    }
    int quiet_score(Move m) const {
        Piece pc = pos.moved_piece(m);
        Square to = m.to();
        int s = th.mainHist[pos.side_to_move()][hist_index(ss, m)];
        if ((ss - 1)->contHist) s += (*(ss - 1)->contHist)[pc][to];
        if ((ss - 2)->contHist) s += (*(ss - 2)->contHist)[pc][to];
        if ((ss - 4)->contHist) s += (*(ss - 4)->contHist)[pc][to] / 2;
        if (P.pawnHistW) s += th.pawnHist[pos.pawn_key() & 511][pc][to] * P.pawnHistW / 128;
        if (P.lowPly && ss->ply < 4) s += th.lowPly[ss->ply][m.from() | (m.to() << 6)] * P.lowPly / (128 * (1 + ss->ply));
        return s;
    }
    // squares where a quiet move is safe or useful, worked out once per node
    Bitboard checkSq[7] = {}, weaker[7] = {};
    void prepare_quiets() {
        const Color us = pos.side_to_move(), them = ~us;
        const Bitboard occ = pos.pieces();
        if (P.checkOrd) {
            const Square k = pos.king_sq(them);
            checkSq[PAWN] = PawnAttacks[them][k];
            checkSq[KNIGHT] = KnightAttacks[k];
            checkSq[BISHOP] = bishop_attacks(k, occ);
            checkSq[ROOK] = rook_attacks(k, occ);
            checkSq[QUEEN] = checkSq[BISHOP] | checkSq[ROOK];
        }
        if (P.threatOrd) {
            const Bitboard pawns = pos.pieces(them, PAWN);
            Bitboard a = them == WHITE ? pawn_attacks_bb<WHITE>(pawns) : pawn_attacks_bb<BLACK>(pawns);
            weaker[KNIGHT] = weaker[BISHOP] = a;
            for (Bitboard b = pos.pieces(them, KNIGHT); b;) a |= KnightAttacks[pop_lsb(b)];
            for (Bitboard b = pos.pieces(them, BISHOP); b;) a |= bishop_attacks(pop_lsb(b), occ);
            weaker[ROOK] = a;
            for (Bitboard b = pos.pieces(them, ROOK); b;) a |= rook_attacks(pop_lsb(b), occ);
            weaker[QUEEN] = a;
        }
    }
    int quiet_extra(Move m) const {
        const PieceType pt = type_of(pos.moved_piece(m));
        int s = 0;
        if (P.checkOrd && (checkSq[pt] & sq_bb(m.to())) && pos.see_ge(m, -75)) s += P.checkOrd;
        if (P.threatOrd && weaker[pt]) {
            const int w = pt == QUEEN ? 3 : pt == ROOK ? 2 : 1;
            s += P.threatOrd * w * (int(weaker[pt] >> m.from() & 1) - int(weaker[pt] >> m.to() & 1));
        }
        return s;
    }
    Move pick_best() {
        int best = cur;
        for (int i = cur + 1; i < end; i++)
            if (scores[i] > scores[best]) best = i;
        std::swap(moves[cur], moves[best]);
        std::swap(scores[cur], scores[best]);
        return moves[cur++];
    }
    bool is_special(Move m) const { return m == ttMove || m == killer1 || m == killer2 || m == counter; }

    Move next() {
        while (true) {
            switch (stage) {
            case ST_TT: case ST_EVASION_TT: case ST_QS_TT:
                stage++;
                if (ttMove) return ttMove;
                break;
            case ST_GEN_NOISY: case ST_QS_GEN: {
                MoveList l;
                pos.generate(l, GEN_NOISY);
                cur = end = 0;
                for (Move m : l) if (m != ttMove) { moves[end] = m; scores[end] = noisy_score(m); end++; }
                stage++;
                break;
            }
            case ST_GOOD_NOISY:
                while (cur < end) {
                    Move m = pick_best();
                    if (pos.see_ge(m, -scores[cur - 1] / 32)) return m;
                    bad[badCount++] = m;
                }
                stage++;
                break;
            case ST_KILLER1:
                stage++;
                if (!skipQuiets && killer1 && killer1 != ttMove && !killer1.is_tactical() && pos.is_pseudo_legal(killer1)) return killer1;
                break;
            case ST_KILLER2:
                stage++;
                if (!skipQuiets && killer2 && killer2 != ttMove && !killer2.is_tactical() && pos.is_pseudo_legal(killer2)) return killer2;
                break;
            case ST_COUNTER:
                stage++;
                if (!skipQuiets && counter && counter != ttMove && !counter.is_tactical() && pos.is_pseudo_legal(counter)) return counter;
                break;
            case ST_GEN_QUIET: {
                cur = end = 0;
                if (!skipQuiets) {
                    MoveList l;
                    pos.generate(l, GEN_QUIET);
                    const bool extra = P.checkOrd || P.threatOrd;
                    if (extra) prepare_quiets();
                    for (Move m : l) if (!is_special(m)) { moves[end] = m; scores[end] = quiet_score(m) + (extra ? quiet_extra(m) : 0); end++; }
                }
                stage++;
                break;
            }
            case ST_QUIET:
                if (!skipQuiets && cur < end) return pick_best();
                stage++;
                break;
            case ST_BAD_NOISY:
                if (badCur < badCount) return bad[badCur++];
                stage = ST_DONE;
                break;
            case ST_GEN_EVASION: {
                MoveList l;
                pos.generate(l, GEN_ALL);
                cur = end = 0;
                for (Move m : l) if (m != ttMove) {
                    moves[end] = m;
                    scores[end] = m.is_tactical() ? 1000000 + noisy_score(m) : quiet_score(m);
                    end++;
                }
                stage++;
                break;
            }
            case ST_EVASION:
                if (cur < end) return pick_best();
                stage = ST_DONE;
                break;
            case ST_QS_NOISY:
                if (cur < end) return pick_best();
                stage = ST_DONE;
                break;
            default:
                return Move::none();
            }
        }
    }
};

bool time_up(SearchThread& th) {
    if (th.hardNodes) return th.nodes.load(std::memory_order_relaxed) >= th.hardNodes;
    if (th.id != 0) return false;
    if (limits.nodes && total_nodes() >= uint64_t(limits.nodes)) return true;
    if ((th.nodes & 1023) != 0) return false;
    if (hardLimit && elapsed_ms() >= hardLimit && !pondering.load(std::memory_order_relaxed)) return true;
    return false;
}

std::string score_str(int s) {
    if (s >= VALUE_MATE_IN_MAX) return "mate " + std::to_string((VALUE_MATE - s + 1) / 2);
    if (s <= -VALUE_MATE_IN_MAX) return "mate -" + std::to_string((VALUE_MATE + s) / 2);
    return "cp " + std::to_string(s);
}

}  // namespace

// ---------------- SearchThread ----------------

void SearchThread::clear() {
    std::memset(mainHist, 0, sizeof(mainHist));
    std::memset(captHist, 0, sizeof(captHist));
    std::memset(contHist, 0, sizeof(contHist));
    std::memset(counterMoves, 0, sizeof(counterMoves));
    std::memset(pawnCorr, 0, sizeof(pawnCorr));
    std::memset(npCorr, 0, sizeof(npCorr));
    std::memset(pawnHist, 0, sizeof(pawnHist));
}

int SearchThread::eval_corrected(int raw) const {
    Color c = pos.side_to_move();
    int corr = pawnCorr[c][pos.pawn_key() & 16383];
    if (P.npCorrW) {
        int np = npCorr[c][WHITE][pos.non_pawn_key(WHITE) & 16383] + npCorr[c][BLACK][pos.non_pawn_key(BLACK) & 16383];
        corr += np * P.npCorrW / 128;
    }
    if (P.r50) raw = raw * (200 - std::min(pos.rule50(), 100)) / 200;
    int v = raw + corr / 256;
    if (Search::evalNoise) {
        // deterministic per position (so TT and re-searches agree), different per game seed
        uint64_t h = (pos.key() ^ Search::noiseSeed) * 0xD6E8FEB86659FD93ULL;
        h ^= h >> 32;
        v += int(h % uint64_t(2 * Search::evalNoise + 1)) - Search::evalNoise;
    }
    return std::clamp(v, -VALUE_TB_WIN + 1, VALUE_TB_WIN - 1);
}

int SearchThread::qsearch(Stack* ss, int alpha, int beta, bool pvNode) {
    nodes.fetch_add(1, std::memory_order_relaxed);
    if (pvNode) { ss->pvLen = 0; selDepth = std::max(selDepth, ss->ply + 1); }
    if (stopPtr->load(std::memory_order_relaxed) || time_up(*this)) { *stopPtr = true; return 0; }
    if (pos.is_draw(ss->ply)) return 0;
    if (ss->ply >= MAX_PLY - 4) return pos.in_check() ? 0 : Eval::evaluate(pos);

    const bool inCheck = pos.in_check();
    bool found;
    TTEntry* tte = tt->probe(pos.key(), found);
    int ttScore = found ? score_from_tt(tte->score, ss->ply, pos.rule50()) : VALUE_NONE;
    Move ttMove = found ? Move(tte->move) : Move::none();
    bool ttPv = pvNode || (found && tte->is_pv());
    if (!pvNode && found && ttScore != VALUE_NONE) {
        Bound b = tte->bound();
        if (b == BOUND_EXACT || (b == BOUND_LOWER && ttScore >= beta) || (b == BOUND_UPPER && ttScore <= alpha)) return ttScore;
    }

    int bestScore, rawEval = VALUE_NONE, futilityBase;
    if (P.threatHist && inCheck) ss->threats = attack_map(pos, ~pos.side_to_move());
    if (inCheck) {
        bestScore = -VALUE_INF;
        futilityBase = -VALUE_INF;
        ss->staticEval = VALUE_NONE;
    } else {
        rawEval = found && tte->eval != VALUE_NONE ? tte->eval : Eval::evaluate(pos);
        ss->staticEval = bestScore = eval_corrected(rawEval);
        if (found && ttScore != VALUE_NONE &&
            (tte->bound() == BOUND_EXACT || (tte->bound() == BOUND_LOWER && ttScore > bestScore) || (tte->bound() == BOUND_UPPER && ttScore < bestScore)))
            bestScore = ttScore;
        if (bestScore >= beta) {
            if (P.qsSoft && std::abs(bestScore) < VALUE_TB_WIN) bestScore = (bestScore + beta) / 2;
            if (!found) tt->store(tte, pos.key(), score_to_tt(bestScore, ss->ply), rawEval, BOUND_LOWER, -1, Move::none(), false);
            return bestScore;
        }
        alpha = std::max(alpha, bestScore);
        futilityBase = ss->staticEval + P.qsFutility;
    }

    MovePicker mp(pos, *this, ss, ttMove, true);
    Move bestMove = Move::none(), m;
    int moveCount = 0;
    const int oldAlpha = alpha;
    while ((m = mp.next())) {
        if (!pos.is_legal(m)) continue;
        moveCount++;
        if (bestScore > -VALUE_MATE_IN_MAX) {
            if (!inCheck && m.is_capture() && !m.is_promo() && futilityBase > -VALUE_INF) {
                PieceType victim = m.is_ep() ? PAWN : type_of(pos.piece_on(m.to()));
                int fv = futilityBase + PieceValue[victim];
                if (fv <= alpha) { bestScore = std::max(bestScore, fv); continue; }
                if (futilityBase <= alpha && !pos.see_ge(m, 1)) { bestScore = std::max(bestScore, futilityBase); continue; }
            }
            if (!pos.see_ge(m, -P.qsSee)) continue;
            if (inCheck && moveCount > 2 && m.is_quiet()) break;  // evasions: only try a couple of quiet evasions once we have a score
        }
        ss->move = m;
        ss->piece = pos.moved_piece(m);
        ss->contHist = &contHist[m.is_capture()][ss->piece][m.to()];
        tt->prefetch(pos.key_after(m));
        pos.make_move(m);
        int score = -qsearch(ss + 1, -beta, -alpha, pvNode);
        pos.unmake_move(m);
        if (stopPtr->load(std::memory_order_relaxed)) return 0;
        if (score > bestScore) {
            bestScore = score;
            if (score > alpha) {
                bestMove = m;
                if (pvNode) {
                    ss->pv[0] = m;
                    std::memcpy(ss->pv + 1, (ss + 1)->pv, (ss + 1)->pvLen * sizeof(Move));
                    ss->pvLen = (ss + 1)->pvLen + 1;
                }
                if (score >= beta) break;
                alpha = score;
            }
        }
    }
    if (inCheck && moveCount == 0) return mated_in(ss->ply);
    if (P.qsSoft && bestScore >= beta && std::abs(bestScore) < VALUE_TB_WIN) bestScore = (bestScore + beta) / 2;
    Bound b = bestScore >= beta ? BOUND_LOWER : (pvNode && bestScore > oldAlpha ? BOUND_EXACT : BOUND_UPPER);
    tt->store(tte, pos.key(), score_to_tt(bestScore, ss->ply), rawEval, b, 0, bestMove, ttPv);
    return bestScore;
}

int SearchThread::search(Stack* ss, int alpha, int beta, int depth, bool cutNode, bool pvNode) {
    if (depth <= 0) return qsearch(ss, alpha, beta, pvNode);
    const bool rootNode = ss->ply == 0;
    nodes.fetch_add(1, std::memory_order_relaxed);
    if (pvNode) { ss->pvLen = 0; selDepth = std::max(selDepth, ss->ply + 1); }
    if (stopPtr->load(std::memory_order_relaxed) || time_up(*this)) { *stopPtr = true; return 0; }

    if (!rootNode) {
        if (pos.is_draw(ss->ply)) return 1 - int(nodes & 2);  // small randomness avoids draw blindness
        if (ss->ply >= MAX_PLY - 4) return pos.in_check() ? 0 : Eval::evaluate(pos);
        // mate distance pruning
        alpha = std::max(alpha, mated_in(ss->ply));
        beta = std::min(beta, mate_in(ss->ply + 1));
        if (alpha >= beta) return alpha;
    }

    const bool inCheck = pos.in_check();
    const Color us = pos.side_to_move();
    ss->inCheck = inCheck;
    (ss + 1)->killers[0] = (ss + 1)->killers[1] = Move::none();
    (ss + 1)->cutoffCnt = 0;
    const Move excluded = ss->excluded;
    ss->doubleExt = (ss - 1)->doubleExt;
    if (P.threatHist && !excluded) ss->threats = attack_map(pos, ~us);

    // ---- TT probe ----
    bool found = false;
    TTEntry* tte = tt->probe(pos.key(), found);
    if (excluded) found = false;
    int ttScore = found ? score_from_tt(tte->score, ss->ply, pos.rule50()) : VALUE_NONE;
    Move ttMove = rootNode ? bestMove : (found ? Move(tte->move) : Move::none());
    if (rootNode && !ttMove && found) ttMove = Move(tte->move);
    ss->ttPv = excluded ? ss->ttPv : (pvNode || (found && tte->is_pv()));
    const bool ttCapture = ttMove && ttMove.is_tactical();

    if (!pvNode && found && ttScore != VALUE_NONE && tte->d() >= depth && pos.rule50() < 90 &&
        !(P.ttCutN && depth <= 8 && cutNode != (ttScore >= beta))) {
        Bound b = tte->bound();
        if ((b == BOUND_LOWER && ttScore >= beta) || (b == BOUND_UPPER && ttScore <= alpha) || b == BOUND_EXACT) {
            // reward a quiet TT move that cuts
            if (ttMove && ttMove.is_quiet() && ttScore >= beta && pos.is_pseudo_legal(ttMove))
                update_entry(mainHist[us][hist_index(ss, ttMove)], history_bonus(depth));
            return ttScore;
        }
    }

    // ---- Static eval ----
    int rawEval = VALUE_NONE, eval;
    bool improving = false;
    if (inCheck) {
        ss->staticEval = eval = VALUE_NONE;
        ss->corrAbs = 0;
    } else if (excluded) {
        eval = ss->staticEval;
    } else {
        rawEval = found && tte->eval != VALUE_NONE ? tte->eval : Eval::evaluate(pos);
        ss->staticEval = eval = eval_corrected(rawEval);
        ss->corrAbs = std::abs(eval - rawEval);
        if (!found) tt->store(tte, pos.key(), VALUE_NONE, rawEval, BOUND_NONE, -1, Move::none(), ss->ttPv);
        // use TT score as a better eval when bound allows
        if (found && ttScore != VALUE_NONE &&
            (tte->bound() == BOUND_EXACT || (tte->bound() == BOUND_LOWER && ttScore > eval) || (tte->bound() == BOUND_UPPER && ttScore < eval)))
            eval = ttScore;
    }
    if (!inCheck) {
        if ((ss - 2)->staticEval != VALUE_NONE) improving = ss->staticEval > (ss - 2)->staticEval;
        else if ((ss - 4)->staticEval != VALUE_NONE) improving = ss->staticEval > (ss - 4)->staticEval;
        // quiet move ordering from eval swing of previous move
        Move pm = (ss - 1)->move;
        if (pm && pm != Move::null() && pm.is_quiet() && (ss - 1)->staticEval != VALUE_NONE && !(ss - 1)->inCheck && !(P.swing && excluded)) {
            int bonus = std::clamp(-10 * ((ss - 1)->staticEval + ss->staticEval), -1500, 1500);
            update_entry(mainHist[~us][hist_index(ss - 1, pm)], bonus);
        }
    }

    bool oppWorsening = false;
    if (!inCheck && !rootNode && (ss - 1)->staticEval != VALUE_NONE) {
        oppWorsening = ss->staticEval > -(ss - 1)->staticEval;
        if (P.hind && !excluded) {
            if ((ss - 1)->reduction >= 3 && !oppWorsening) depth++;
            else if ((ss - 1)->reduction >= 2 && depth >= 2 && ss->staticEval + (ss - 1)->staticEval > 170) depth--;
        }
    }

    if (!pvNode && !inCheck && !excluded) {
        // Reverse futility pruning
        if (depth <= P.rfpDepth && !(P.rfpTtPv && ss->ttPv) && eval - P.rfpMargin * (depth - improving) + P.oppWorse * oppWorsening >= beta && eval < VALUE_TB_WIN)
            return (eval + beta) / 2;
        // Razoring
        if (depth <= 3 && eval + P.razorMargin * depth < alpha) {
            int v = qsearch(ss, alpha, alpha + 1, false);
            if (v <= alpha) return v;
        }
        // Null move pruning
        if (cutNode && (ss - 1)->move != Move::null() && eval >= beta && ss->staticEval >= beta - 20 * depth + P.nmpStatic &&
            pos.has_non_pawns(us) && beta > -VALUE_TB_WIN) {
            int R = P.nmpBase + depth / P.nmpDiv + std::min((eval - beta) / P.nmpEvalDiv, 3);
            ss->move = Move::null();
            ss->piece = NO_PIECE;
            ss->contHist = &contHist[0][W_PAWN][A1];  // dummy slot (rarely matches real moves)
            pos.make_null();
            int v = -search(ss + 1, -beta, -beta + 1, depth - R, false, false);
            pos.unmake_null();
            if (stopPtr->load(std::memory_order_relaxed)) return 0;
            if (v >= beta) {
                if (v >= VALUE_TB_WIN) v = beta;
                return v;
            }
        }
        // ProbCut
        int pcBeta = beta + P.pcMargin - P.pcImp * improving;
        if (depth >= 5 && std::abs(beta) < VALUE_TB_WIN &&
            !(found && tte->d() >= depth - 3 && ttScore != VALUE_NONE && ttScore < pcBeta)) {
            MovePicker mp(pos, *this, ss, ttCapture ? ttMove : Move::none(), true);
            Move m;
            while ((m = mp.next())) {
                if (!m.is_tactical() || !pos.is_legal(m) || !pos.see_ge(m, pcBeta - ss->staticEval)) continue;
                ss->move = m;
                ss->piece = pos.moved_piece(m);
                ss->contHist = &contHist[m.is_capture()][ss->piece][m.to()];
                pos.make_move(m);
                int v = -qsearch(ss + 1, -pcBeta, -pcBeta + 1, false);
                if (v >= pcBeta) v = -search(ss + 1, -pcBeta, -pcBeta + 1, depth - 4, !cutNode, false);
                pos.unmake_move(m);
                if (stopPtr->load(std::memory_order_relaxed)) return 0;
                if (v >= pcBeta) {
                    tt->store(tte, pos.key(), score_to_tt(v, ss->ply), rawEval, BOUND_LOWER, depth - 3, m, ss->ttPv);
                    return v - (pcBeta - beta);
                }
            }
        }
    }

    // the TT already says this is far above beta, only a little less deep than we want
    if (P.smallPc && !pvNode && !excluded && found && (tte->bound() & BOUND_LOWER) && tte->d() >= depth - 4 && ttScore != VALUE_NONE &&
        ttScore >= beta + P.smallPc && std::abs(beta) < VALUE_TB_WIN && std::abs(ttScore) < VALUE_TB_WIN)
        return beta + P.smallPc;

    // Internal iterative reduction
    if ((pvNode || cutNode) && depth >= 4 && !ttMove) depth--;

    // ---- Move loop ----
    MovePicker mp(pos, *this, ss, ttMove, false);
    Move bestMove = Move::none(), m;
    int bestScore = -VALUE_INF, moveCount = 0;
    const int oldAlpha = alpha;
    Move quietsTried[64], noisyTried[32];
    int nq = 0, nn = 0;

    while ((m = mp.next())) {
        if (m == excluded || !pos.is_legal(m)) continue;
        if (rootNode && std::find(rootMoves.begin(), rootMoves.end(), m) == rootMoves.end()) continue;
        moveCount++;
        const bool quiet = m.is_quiet();
        const Piece pc = pos.moved_piece(m);
        int hist = quiet ? mainHist[us][hist_index(ss, m)] +
                               ((ss - 1)->contHist ? (*(ss - 1)->contHist)[pc][m.to()] : 0) +
                               ((ss - 2)->contHist ? (*(ss - 2)->contHist)[pc][m.to()] : 0) +
                               (P.pawnHistW ? pawnHist[pos.pawn_key() & 511][pc][m.to()] * P.pawnHistW / 128 : 0)
                         : captHist[pc][m.to()][m.is_ep() ? PAWN : (pos.piece_on(m.to()) == NO_PIECE ? 0 : type_of(pos.piece_on(m.to())))];
        int r = Reductions[quiet][std::min(depth, 63)][std::min(moveCount, 63)];
        int lmrDepth = std::max(depth - 1 - r / 1024, 0);

        // ---- Shallow pruning ----
        if (!rootNode && bestScore > -VALUE_TB_WIN && pos.has_non_pawns(us)) {
            if (moveCount >= (P.lmpBase + depth * depth) / (2 - improving)) mp.skipQuiets = true;
            if (quiet) {
                if (mp.skipQuiets) continue;
                if (lmrDepth < 6 && hist < -P.histPrune * depth) continue;
                if (!inCheck && lmrDepth < P.futDepth && ss->staticEval + P.futBase + P.futMul * lmrDepth + hist / 32 <= alpha) {
                    mp.skipQuiets = true;
                    continue;
                }
                if (!pos.see_ge(m, -P.seeQuiet * lmrDepth)) continue;
            } else {
                if (P.capFut && !inCheck && !m.is_promo() && lmrDepth < 7 && m.is_capture() &&
                    ss->staticEval + P.capFut + P.capFut * lmrDepth + PieceValue[m.is_ep() ? PAWN : type_of(pos.piece_on(m.to()))] + hist / 32 <= alpha) continue;
                if (!pos.see_ge(m, -P.seeNoisy * depth * depth)) continue;
            }
        }

        // ---- Extensions ----
        int ext = 0;
        if (!rootNode && m == ttMove && !excluded && depth >= P.seDepth && found && (tte->bound() & BOUND_LOWER) &&
            tte->d() >= depth - 3 && std::abs(ttScore) < VALUE_TB_WIN && ss->ply < 2 * rootDepth) {
            int sBeta = ttScore - depth * P.seMul;
            int sDepth = (depth - 1) / 2;
            ss->excluded = m;
            int v = search(ss, sBeta - 1, sBeta, sDepth, cutNode, false);
            ss->excluded = Move::none();
            if (stopPtr->load(std::memory_order_relaxed)) return 0;
            if (v < sBeta) {
                ext = 1;
                if (!pvNode && v < sBeta - P.seDouble && ss->doubleExt <= 6) {
                    ext = 2; ss->doubleExt++;
                    if (P.seTriple && m.is_quiet() && v < sBeta - P.seTriple) ext = 3;
                }
            } else if (sBeta >= beta) {
                return sBeta;  // multi-cut
            } else if (ttScore >= beta) {
                ext = -1;
            } else if (cutNode) {
                ext = -1;
            }
        }

        ss->move = m;
        ss->piece = pc;
        ss->contHist = &contHist[m.is_capture()][pc][m.to()];
        uint64_t nodesBefore = nodes;
        tt->prefetch(pos.key_after(m));
        pos.make_move(m);
        const bool givesCheck = pos.in_check();
        int newDepth = depth - 1 + ext;
        int score = -VALUE_INF;

        // ---- Late move reductions ----
        if (depth >= 2 && moveCount > 1 + rootNode && (quiet || !ss->ttPv || P.noisyPv)) {
            r += P.lmrPv * !pvNode - P.lmrTtPv * ss->ttPv;
            r += P.lmrCut * cutNode;
            r += P.lmrTtCap * ttCapture;
            r -= P.lmrCheck * givesCheck;
            r -= ss->corrAbs * P.corrLmr;
            r -= hist * 1024 / (quiet ? P.lmrHistQ : P.lmrHistN);
            if (m == mp.killer1 || m == mp.killer2 || m == mp.counter) r -= P.lmrSpecial;
            if ((ss + 1)->cutoffCnt > 3) r += P.lmrCutoffs;
            int d = std::clamp(newDepth - r / 1024, 1, newDepth + 1);
            ss->reduction = newDepth - d;
            score = -search(ss + 1, -alpha - 1, -alpha, d, true, false);
            ss->reduction = 0;
            if (score > alpha && d < newDepth) {
                bool deeper = score > bestScore + P.deeper + 2 * newDepth;
                bool shallower = score < bestScore + newDepth;
                newDepth += deeper - shallower;
                score = -search(ss + 1, -alpha - 1, -alpha, newDepth, !cutNode, false);
                if (P.postLmr && quiet && !stopPtr->load(std::memory_order_relaxed) && (score <= alpha || score >= beta)) {
                    const int b = history_bonus(newDepth) * P.postLmr / (score >= beta ? 128 : -128);
                    for (int i : {1, 2, 4})
                        if ((ss - i)->contHist && (ss - i)->move != Move::null()) update_entry((*(ss - i)->contHist)[pc][m.to()], i == 4 ? b / 2 : b);
                }
            }
        } else if (!pvNode || moveCount > 1) {
            score = -search(ss + 1, -alpha - 1, -alpha, newDepth, !cutNode, false);
        }
        if (pvNode && (moveCount == 1 || score > alpha)) {
            score = -search(ss + 1, -beta, -alpha, newDepth, false, true);
        }
        pos.unmake_move(m);
        if (stopPtr->load(std::memory_order_relaxed)) return 0;
        if (rootNode) rootMoveNodes[m.from() | (m.to() << 6)] += nodes - nodesBefore;

        if (score > bestScore) {
            bestScore = score;
            if (score > alpha) {
                bestMove = m;
                if (pvNode) {
                    ss->pv[0] = m;
                    std::memcpy(ss->pv + 1, (ss + 1)->pv, (ss + 1)->pvLen * sizeof(Move));
                    ss->pvLen = (ss + 1)->pvLen + 1;
                }
                if (score >= beta) { ss->cutoffCnt++; break; }
                alpha = score;
                if (P.alphaRed && depth > 2 && depth < 14 && std::abs(score) < VALUE_TB_WIN) depth = std::max(depth - P.alphaRed, 1);
            }
        }
        if (m != bestMove) {
            if (quiet && nq < 64) quietsTried[nq++] = m;
            else if (!quiet && nn < 32) noisyTried[nn++] = m;
        }
    }

    if (moveCount == 0) return excluded ? alpha : inCheck ? mated_in(ss->ply) : 0;

    if (P.softFail && bestScore >= beta && std::abs(bestScore) < VALUE_TB_WIN && std::abs(beta) < VALUE_TB_WIN)
        bestScore = (bestScore * depth + beta) / (depth + 1);

    // ---- History updates ----
    if (bestScore >= beta) {
        int bonus = history_bonus(depth + (P.bonusOver && bestScore > beta + P.bonusOver));
        const int malus = bonus * P.malusPct / 100;
        auto capVictim = [&](Move mv) {
            return mv.is_ep() ? PAWN : (pos.piece_on(mv.to()) == NO_PIECE ? PieceType(0) : type_of(pos.piece_on(mv.to())));
        };
        auto updateCont = [&](Piece pc, Square to, int b) {
            for (int i : {1, 2, 4})
                if ((ss - i)->contHist && (ss - i)->move != Move::null()) update_entry((*(ss - i)->contHist)[pc][to], i == 4 ? b / 2 : b);
        };
        if (bestMove.is_quiet()) {
            if (ss->killers[0] != bestMove) { ss->killers[1] = ss->killers[0]; ss->killers[0] = bestMove; }
            Move prev = (ss - 1)->move;
            if (prev && prev != Move::null()) counterMoves[(ss - 1)->piece][prev.to()] = bestMove;
            update_entry(mainHist[us][hist_index(ss, bestMove)], bonus);
            updateCont(pos.moved_piece(bestMove), bestMove.to(), bonus);
            auto& ph = pawnHist[pos.pawn_key() & 511];
            if (P.pawnHistW) update_entry(ph[pos.moved_piece(bestMove)][bestMove.to()], bonus);
            if (P.lowPly && ss->ply < 4) update_entry(lowPly[ss->ply][bestMove.from() | (bestMove.to() << 6)], bonus);
            for (int i = 0; i < nq; i++) {
                if (P.lowPly && ss->ply < 4) update_entry(lowPly[ss->ply][quietsTried[i].from() | (quietsTried[i].to() << 6)], -malus);
                update_entry(mainHist[us][hist_index(ss, quietsTried[i])], -malus);
                updateCont(pos.moved_piece(quietsTried[i]), quietsTried[i].to(), -malus);
                if (P.pawnHistW) update_entry(ph[pos.moved_piece(quietsTried[i])][quietsTried[i].to()], -malus);
            }
        } else {
            update_entry(captHist[pos.moved_piece(bestMove)][bestMove.to()][capVictim(bestMove)], bonus);
        }
        for (int i = 0; i < nn; i++)
            update_entry(captHist[pos.moved_piece(noisyTried[i])][noisyTried[i].to()][capVictim(noisyTried[i])], -bonus);
        // penalize opponent's previous quiet move that got refuted early
        Move pm = (ss - 1)->move;
        if (pm && pm != Move::null() && pm.is_quiet() && moveCount <= 2 && (ss - 1)->piece != NO_PIECE) {
            for (int i : {2, 3})
                if ((ss - i)->contHist && (ss - i)->move != Move::null()) update_entry((*(ss - i)->contHist)[(ss - 1)->piece][pm.to()], -bonus);
        }
    }

    // every move failed low: the opponent's quiet move that led here was a good one
    if (P.priorBonus && !excluded && !rootNode && bestScore <= oldAlpha) {
        Move pm = (ss - 1)->move;
        if (pm && pm != Move::null() && pm.is_quiet() && (ss - 1)->piece != NO_PIECE) {
            int b = history_bonus(depth) * P.priorBonus / 128;
            update_entry(mainHist[~us][hist_index(ss - 1, pm)], b);
            for (int i : {2, 3})
                if ((ss - i)->contHist && (ss - i)->move != Move::null()) update_entry((*(ss - i)->contHist)[(ss - 1)->piece][pm.to()], b);
        }
    }

    if (!excluded && !(rootNode && pvIndex)) {  // a 2nd or 3rd line is not the value of the position
        Bound b = bestScore >= beta ? BOUND_LOWER : (pvNode && bestMove ? BOUND_EXACT : BOUND_UPPER);
        tt->store(tte, pos.key(), score_to_tt(bestScore, ss->ply), rawEval, b, depth, bestMove, ss->ttPv);
        // eval correction history from search result
        if (!inCheck && (!bestMove || bestMove.is_quiet()) && ss->staticEval != VALUE_NONE &&
            !(b == BOUND_LOWER && bestScore <= ss->staticEval) && !(b == BOUND_UPPER && bestScore >= ss->staticEval)) {
            int diff = std::clamp((bestScore - ss->staticEval) * 256, -16384 * 2, 16384 * 2);
            int w = std::min(depth + 1, 16);
            auto upd = [&](int16_t& e) {
                e = int16_t(std::clamp((e * (256 - w) + diff * w) / 256, -8192 * 4 + 1, 8192 * 4 - 1));
            };
            upd(pawnCorr[us][pos.pawn_key() & 16383]);
            if (P.npCorrW) {
                upd(npCorr[us][WHITE][pos.non_pawn_key(WHITE) & 16383]);
                upd(npCorr[us][BLACK][pos.non_pawn_key(BLACK) & 16383]);
            }
        }
    }
    return bestScore;
}

void SearchThread::search_root() {
    // root moves
    rootMoves.clear();
    MoveList legal;
    pos.legal_moves(legal);
    for (Move m : legal)
        if (hardNodes || limits.searchmoves.empty() || std::find(limits.searchmoves.begin(), limits.searchmoves.end(), m) != limits.searchmoves.end()) rootMoves.push_back(m);
    ponderMove = Move::none();
    std::memset(lowPly, 0, sizeof(lowPly));
    std::memset(rootMoveNodes, 0, sizeof(rootMoveNodes));
    bestMove = rootMoves.empty() ? Move::none() : rootMoves[0];
    bestScore = -VALUE_INF;
    completedDepth = 0;
    if (rootMoves.empty()) return;

    Stack stackArr[MAX_PLY + 10];
    Stack* ss = stackArr + 6;
    for (int i = 0; i < MAX_PLY + 4; i++) (ss + i)->ply = i;

    int maxDepth = hardNodes ? MAX_PLY - 10 : limits.depth ? std::min(limits.depth, MAX_PLY - 10) : MAX_PLY - 10;
    if (multiPV > 1 && id == 0 && !hardNodes && rootMoves.size() > 1) { search_root_multi(ss, maxDepth); return; }
    int prevScore = 0, avgScore = 0;
    Move lastBest = Move::none();
    int stability = 0;
    for (rootDepth = 1; rootDepth <= maxDepth; rootDepth++) {
        selDepth = 0;
        int delta = P.aspDelta, alpha = -VALUE_INF, beta = VALUE_INF;
        if (rootDepth >= 4) {
            alpha = std::max(prevScore - delta, -VALUE_INF);
            beta = std::min(prevScore + delta, VALUE_INF);
        }
        int score;
        int failHighCount = 0;
        Move iterBest = bestMove;
        while (true) {
            int d = std::max(1, rootDepth - failHighCount);
            score = search(ss, alpha, beta, d, false, true);
            if (stopPtr->load(std::memory_order_relaxed)) break;
            if (ss->pvLen > 0) iterBest = ss->pv[0];
            if (score <= alpha) {
                beta = (alpha + beta) / 2;
                alpha = std::max(score - delta, -VALUE_INF);
                failHighCount = 0;
            } else if (score >= beta) {
                beta = std::min(score + delta, VALUE_INF);
                failHighCount = std::min(failHighCount + 1, 3);
                if (ss->pvLen > 0) bestMove = ss->pv[0];
            } else break;
            delta += delta / 2;
        }
        if (stopPtr->load(std::memory_order_relaxed) && completedDepth > 0) {
            // moves are tried best first and only a finished one gets here, so it beats the last iteration's choice
            if (P.partial && ss->pvLen > 0) { bestMove = ss->pv[0]; ponderMove = ss->pvLen > 1 ? ss->pv[1] : Move::none(); }
            break;
        }
        if (ss->pvLen > 0) bestMove = ss->pv[0];
        else bestMove = iterBest;
        ponderMove = ss->pvLen > 1 ? ss->pv[1] : Move::none();
        bestScore = score;
        const int scoreDrop = rootDepth > 1 ? avgScore - score : 0;
        avgScore = rootDepth > 1 ? (avgScore + score) / 2 : score;
        prevScore = score;
        completedDepth = rootDepth;

        if (id == 0 && !silent && !hardNodes) {
            int64_t ms = std::max<int64_t>(elapsed_ms(), 1);
            uint64_t n = total_nodes();
            std::ostringstream o;
            o << "info depth " << rootDepth << " seldepth " << selDepth << " score " << score_str(score)
              << " nodes " << n << " nps " << n * 1000 / ms << " hashfull " << tt->hashfull() << " time " << ms << " pv";
            for (int i = 0; i < ss->pvLen; i++) o << " " << move_to_uci(ss->pv[i]);
            if (ss->pvLen == 0) o << " " << move_to_uci(bestMove);
            std::cout << o.str() << std::endl;
        }
        if (stopPtr->load(std::memory_order_relaxed)) break;

        if (softNodes && nodes.load() >= softNodes) break;
        if (id == 0 && !hardNodes) {
            if (limits.mate && std::abs(score) >= VALUE_MATE_IN_MAX && (VALUE_MATE - std::abs(score) + 1) / 2 <= limits.mate) break;
            // a found forced mate for us can only get shorter with more depth: stop once well confirmed
            if (!limits.infinite && !pondering && score >= VALUE_MATE_IN_MAX && rootDepth >= 2 * (VALUE_MATE - score) + 8) break;
            // soft time management
            if (softLimit) {
                stability = bestMove == lastBest ? std::min(stability + 1, 10) : 0;
                lastBest = bestMove;
                double stabilityScale = 1.3 - 0.06 * stability;  // 1.3 .. 0.7
                uint64_t tot = std::max<uint64_t>(nodes.load(), 1);
                double frac = double(rootMoveNodes[bestMove.from() | (bestMove.to() << 6)]) / tot;
                double nodeScale = (1.6 - frac) * 1.25;  // ~0.75 .. 2.0
                double scoreScale = std::clamp(1.0 + scoreDrop * P.tmScore / 1000.0, 0.8, 1.5);
                if (rootDepth >= 5 && elapsed_ms() > softLimit * stabilityScale * nodeScale * scoreScale) {
                    if (!pondering) break;
                    stopOnHit = true;
                }
            }
        }
    }
}

// MultiPV: at each depth, search the root once per line, each time leaving out the moves already
// chosen as better lines. Only the main thread does this; it is used by the web analysis board.
void SearchThread::search_root_multi(Stack* ss, int maxDepth) {
    struct Line { Move pv[MAX_PLY + 1]; int len = 0; int score = -VALUE_INF; };
    const std::vector<Move> all = rootMoves;
    const int k = std::min<int>(multiPV, int(all.size()));
    std::vector<Line> lines(k), prev;
    for (rootDepth = 1; rootDepth <= maxDepth; rootDepth++) {
        std::vector<Line> cur;
        std::vector<Move> taken;
        bool aborted = false;
        for (int li = 0; li < k; li++) {
            pvIndex = li;
            rootMoves.clear();
            for (Move m : all)
                if (std::find(taken.begin(), taken.end(), m) == taken.end()) rootMoves.push_back(m);
            // order hint: this line's move from the previous depth, if still available
            bestMove = rootMoves[0];
            for (auto& l : prev)
                if (l.len && std::find(rootMoves.begin(), rootMoves.end(), l.pv[0]) != rootMoves.end()) { bestMove = l.pv[0]; break; }
            selDepth = 0;
            int prevScore = li < int(prev.size()) ? prev[li].score : 0;
            int delta = P.aspDelta, alpha = -VALUE_INF, beta = VALUE_INF;
            if (rootDepth >= 4 && li < int(prev.size())) {
                alpha = std::max(prevScore - delta, -VALUE_INF);
                beta = std::min(prevScore + delta, VALUE_INF);
            }
            int score;
            while (true) {
                score = search(ss, alpha, beta, rootDepth, false, true);
                if (stopPtr->load(std::memory_order_relaxed)) break;
                if (score <= alpha) { beta = (alpha + beta) / 2; alpha = std::max(score - delta, -VALUE_INF); }
                else if (score >= beta) beta = std::min(score + delta, VALUE_INF);
                else break;
                delta += delta / 2;
            }
            if (stopPtr->load(std::memory_order_relaxed)) { aborted = true; break; }
            Line l;
            l.score = score;
            l.len = ss->pvLen;
            if (l.len) std::memcpy(l.pv, ss->pv, l.len * sizeof(Move));
            else { l.pv[0] = bestMove; l.len = 1; }
            taken.push_back(l.pv[0]);
            cur.push_back(l);
        }
        if (aborted && !prev.empty()) break;
        if (aborted) { if (!cur.empty()) prev = cur; break; }
        std::stable_sort(cur.begin(), cur.end(), [](const Line& a, const Line& b) { return a.score > b.score; });
        prev = cur;
        bestMove = prev[0].pv[0];
        bestScore = prev[0].score;
        completedDepth = rootDepth;
        if (!silent) {
            int64_t ms = std::max<int64_t>(elapsed_ms(), 1);
            uint64_t n = total_nodes();
            for (int li = 0; li < int(prev.size()); li++) {
                std::ostringstream o;
                o << "info depth " << rootDepth << " multipv " << li + 1 << " score " << score_str(prev[li].score)
                  << " nodes " << n << " nps " << n * 1000 / ms << " time " << ms << " pv";
                for (int i = 0; i < prev[li].len; i++) o << " " << move_to_uci(prev[li].pv[i]);
                std::cout << o.str() << std::endl;
            }
        }
        if (softNodes && nodes.load() >= softNodes) break;
        if (softLimit && elapsed_ms() > softLimit) {
            if (!pondering) break;
            stopOnHit = true;
        }
    }
    rootMoves = all;
    pvIndex = 0;
    if (!prev.empty()) { bestMove = prev[0].pv[0]; bestScore = prev[0].score; ponderMove = prev[0].len > 1 ? prev[0].pv[1] : Move::none(); }
}

// ---------------- Global control ----------------

bool Search::set_param(const std::string& name, int value) {
#define SETP(n) if (name == #n) { P.n = value; init_reductions(); return true; }
    TUNE_LIST(SETP)
#undef SETP
    return false;
}

void Search::init() {
    init_reductions();
    if (threads.empty()) set_threads(1);
}

void Search::set_threads(int n) {
    wait();
    threads.clear();
    for (int i = 0; i < n; i++) {
        threads.push_back(std::make_unique<SearchThread>());
        threads.back()->id = i;
        threads.back()->tt = &TT;
        threads.back()->stopPtr = &stop;
        threads.back()->clear();
    }
}

void Search::new_game() {
    wait();
    for (auto& t : threads) t->clear();
    TT.clear();
}

uint64_t Search::total_nodes() {
    uint64_t n = 0;
    for (auto& t : threads) n += t->nodes.load(std::memory_order_relaxed);
    return n;
}

static void compute_time(const Position& pos) {
    softLimit = hardLimit = 0;
    Color us = pos.side_to_move();
    if (limits.movetime) { softLimit = 0; hardLimit = std::max<int64_t>(limits.movetime - moveOverhead, 1); return; }
    if (limits.infinite || !(limits.time[us] || limits.timed[us])) return;
    int64_t t = limits.time[us], inc = limits.inc[us];
    int mtg = limits.movestogo ? std::min(limits.movestogo, 40) : 30;
    int64_t avail = std::max<int64_t>(t - moveOverhead, 1);
    double base = double(avail) / mtg + inc * 0.85;
    softLimit = std::max<int64_t>(int64_t(base * P.softPct / 100.0), 1);
    hardLimit = std::max<int64_t>(std::min<int64_t>(int64_t(base * P.hardMul / 100.0), int64_t(avail * 0.6)), 1);
    softLimit = std::min(softLimit, hardLimit);
}

static std::atomic<int> helpersLeft{0};  // threads besides the first that are still searching

// Several threads: each has its own best move. The one with the most depth and score behind it is played.
static const SearchThread& vote() {
    const SearchThread* best = threads[0].get();
    if (!P.vote || threads.size() < 2 || multiPV > 1 || limits.depth || (skillLevel >= 1 && skillLevel <= 9)) return *best;
    int low = VALUE_NONE;
    for (auto& t : threads)
        if (t->completedDepth && t->bestMove) low = std::min(low, t->bestScore);
    auto votes = [&](Move m) {
        int64_t v = 0;
        for (auto& t : threads)
            if (t->completedDepth && t->bestMove == m) v += int64_t(t->bestScore - low + 14) * t->completedDepth;
        return v;
    };
    for (auto& t : threads) {
        if (!t->completedDepth || !t->bestMove) continue;
        if (is_mate_score(best->bestScore) || is_mate_score(t->bestScore)) {  // a sure result: the best score wins
            if (t->bestScore > best->bestScore) best = t.get();
        } else if (votes(t->bestMove) > votes(best->bestMove)) best = t.get();
    }
    return *best;
}

void Search::start(const Position& pos, const Limits& lim) {
    wait();
    limits = lim;
    if (skillLevel >= 1 && skillLevel <= 9) {
        // weaker levels for casual play: shallow searches plus eval noise (level 10 / 0 = full strength)
        static const int depthCap[10] = {0, 1, 1, 2, 3, 4, 6, 7, 9, 64};
        static const uint64_t nodeCap[10] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 30000};
        static const int noise[10] = {0, 400, 250, 180, 120, 80, 30, 30, 15, 15};
        limits.depth = limits.depth ? std::min(limits.depth, depthCap[skillLevel]) : depthCap[skillLevel];
        if (nodeCap[skillLevel]) limits.nodes = limits.nodes ? std::min<uint64_t>(limits.nodes, nodeCap[skillLevel]) : nodeCap[skillLevel];
        evalNoise = noise[skillLevel];
    }
    stop = false;
    pondering = limits.ponder;
    stopOnHit = false;
    startTime = Clock::now();
    compute_time(pos);
    TT.new_search();
    for (auto& t : threads) {
        t->pos = pos;
        t->nodes = 0;
    }
    jobs.clear();
    jobs.reserve(threads.size());
    helpersLeft = int(threads.size()) - 1;
    for (size_t i = 0; i < threads.size(); i++) {
        jobs.emplace_back([i] {
            threads[i]->search_root();
            if (i) helpersLeft--;
            else {
                // In infinite/ponder mode wait for stop before reporting
                while ((limits.infinite || pondering) && !stop) std::this_thread::sleep_for(std::chrono::milliseconds(1));
                stop = true;
                if (P.vote)
                    while (helpersLeft > 0) std::this_thread::yield();
                const SearchThread& th = vote();
                if (!silent) {
                    std::string o = "bestmove " + move_to_uci(th.bestMove);
                    // the best move can change after the reply was noted: only pass on a reply that fits it
                    if (th.bestMove && th.ponderMove) {
                        Position end = th.pos;
                        end.make_move(th.bestMove);
                        if (end.is_pseudo_legal(th.ponderMove) && end.is_legal(th.ponderMove)) o += " ponder " + move_to_uci(th.ponderMove);
                    }
                    std::cout << o << std::endl;
                }
            }
        });
    }
#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
    // simple browser build: no threads, search runs on the caller (a Web Worker)
    jobs[0]();
    return;
#endif
    for (size_t i = 0; i < jobs.size(); i++) {
        pthread_attr_t attr;
        pthread_attr_init(&attr);
#ifdef __EMSCRIPTEN__
        pthread_attr_setstacksize(&attr, 8 * 1024 * 1024);  // taken from the page's memory; the deepest search needs about 3 MB
#else
        pthread_attr_setstacksize(&attr, 64 * 1024 * 1024);
#endif
        Worker w;
        w.live = pthread_create(&w.t, &attr, run_job, &jobs[i]) == 0;
        if (!w.live && i) helpersLeft--;
        pthread_attr_destroy(&attr);
        workers.push_back(w);
    }
}

void Search::ponderhit() {
    pondering = false;  // the clock limits count from here on (time since "go" included)
    if (stopOnHit) stop = true;
}

void Search::wait() {
    if (limits.infinite || pondering) stop = true;  // it would never end by itself
    for (auto& w : workers) if (w.live) pthread_join(w.t, nullptr);
    workers.clear();
}

Move Search::best_move() { return threads[0]->bestMove; }
int Search::last_score() { return threads[0]->bestScore; }

void Search::bench(int depth) {
    const char* fens[] = {
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
        "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
        "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
        "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
        "r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP1B1PPP/R2QKB1R w KQ - 0 8",
        "2r3k1/pp3ppp/4p3/3pP3/3P4/P4N2/1P3PPP/2R3K1 w - - 0 25",
        "8/8/4k3/8/2p5/8/B2K4/8 w - - 0 1",
        "r1b2rk1/2q1b1pp/p2ppn2/1p6/3QP3/1BN1B3/PPP3PP/R4RK1 w - - 0 1",
        "3r1rk1/p4ppp/1qp1b3/2n1P3/8/2N1BQ2/PP3PPP/3R1RK1 w - - 0 18",
        "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1",
        "r2q1rk1/ppp2ppp/2n1bn2/2b1p3/3pP3/3P1NPP/PPP1NPB1/R1BQ1RK1 b - - 0 9",
        "8/5p1k/6p1/8/3B4/1P6/P4PPP/6K1 w - - 0 40",
        "4rrk1/pp1n3p/3q2pQ/2p1pb2/2PP4/2P3N1/P2B2PP/4RRK1 b - - 7 19",
        "1r3k2/4q3/2Pp3b/3Bp3/2Q2p2/1p1P2P1/1P2KP2/3N4 w - - 0 1",
    };
    bool oldSilent = silent;
    silent = true;
    uint64_t total = 0;
    auto t0 = Clock::now();
    for (const char* f : fens) {
        new_game();
        Position p;
        p.set_fen(f);
        Limits l;
        l.depth = depth;
        start(p, l);
        wait();
        total += total_nodes();
    }
    double s = std::chrono::duration<double>(Clock::now() - t0).count();
    silent = oldSilent;
    std::cout << total << " nodes " << uint64_t(total / s) << " nps" << std::endl;
}
