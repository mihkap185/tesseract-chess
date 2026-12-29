#pragma once
#include "position.h"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <memory>
#include <string>
#include <thread>
#include <vector>
#include <condition_variable>
#include <mutex>

struct Limits {
    int64_t time[2] = {0, 0}, inc[2] = {0, 0};
    bool timed[2] = {false, false};  // a clock was given (it may read 0)
    int movestogo = 0, depth = 0, mate = 0;
    int64_t movetime = 0, nodes = 0;
    bool infinite = false;
    bool ponder = false;                  // thinking on the opponent's time until "ponderhit"
    std::vector<Move> searchmoves;        // only look at these (empty = all)
};

using HistEntry = int16_t;
using PieceToHistory = HistEntry[PIECE_NB][SQ_NB];

struct Stack {
    Move pv[MAX_PLY + 1];
    int pvLen = 0;
    int ply = 0;
    int staticEval = VALUE_NONE;
    Move move;
    Move excluded;
    Move killers[2];
    Piece piece = NO_PIECE;
    PieceToHistory* contHist = nullptr;
    bool inCheck = false;
    bool ttPv = false;
    int cutoffCnt = 0;
    int doubleExt = 0;
    int reduction = 0;
    int corrAbs = 0;       // size of the eval correction here
    Bitboard threats = 0;  // squares the opponent attacks (threatHist)
};

class TranspositionTable;
struct SearchThread {
    int id = 0;
    TranspositionTable* tt = nullptr;
    std::atomic<bool>* stopPtr = nullptr;
    uint64_t softNodes = 0, hardNodes = 0;  // used by datagen (0 = normal timed search)
    Position pos;
    std::atomic<uint64_t> nodes{0};
    int selDepth = 0;
    int rootDepth = 0;
    int completedDepth = 0;
    int pvIndex = 0;     // which line of a MultiPV search this is
    Move bestMove, ponderMove;  // ponderMove: the reply we expect, or none
    int bestScore = -VALUE_INF;
    std::vector<Move> rootMoves;
    uint64_t rootMoveNodes[4096];  // indexed by from|to<<6

    // Histories
    int16_t mainHist[COLOR_NB][4 * SQ_NB * SQ_NB];  // [side][from | to << 6 | threat bits]
    int16_t captHist[PIECE_NB][SQ_NB][PT_NB];
    PieceToHistory contHist[2][PIECE_NB][SQ_NB];  // [isCapture][prevPiece][prevTo]
    Move counterMoves[PIECE_NB][SQ_NB];
    int16_t pawnCorr[COLOR_NB][16384];
    int16_t npCorr[COLOR_NB][COLOR_NB][16384];  // [stm][piece color][non-pawn key]

    int16_t lowPly[4][SQ_NB * SQ_NB];                       // quiet moves close to the root, this search only
    int16_t pawnHist[512][PIECE_NB][SQ_NB];                 // [pawn structure][piece][to]

    void clear();
    void search_root();
    void search_root_multi(Stack* ss, int maxDepth);
    int search(Stack* ss, int alpha, int beta, int depth, bool cutNode, bool pvNode);
    int qsearch(Stack* ss, int alpha, int beta, bool pvNode);
    int eval_corrected(int raw) const;
};

namespace Search {
extern std::atomic<bool> stop;
extern Limits limits;
extern int moveOverhead;
extern int skillLevel;       // 1..9 = weaker web levels, 0 or 10 = full strength
extern int evalNoise;        // weaker play: +-evalNoise cp of hashed noise on static evals (0 = off)
extern uint64_t noiseSeed;
extern int multiPV;           // number of root lines to report (1 = normal search)
extern bool silent;
void init();
void set_threads(int n);
bool set_param(const std::string& name, int value);  // hidden tuning options (setoption name T_<param>)
void new_game();
void start(const Position& pos, const Limits& lim);  // async
void wait();       // for the search to end; an endless one is stopped first
void ponderhit();
Move best_move();
int last_score();
uint64_t total_nodes();
void bench(int depth);
}
