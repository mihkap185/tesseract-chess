#pragma once
#include "position.h"

uint64_t perft(Position& pos, int depth);
void perft_divide(Position& pos, int depth);
bool perft_suite(int maxDepthCap = 99);
bool selftest();
bool nnue_check();
