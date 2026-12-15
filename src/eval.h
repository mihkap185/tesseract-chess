#pragma once
#include "position.h"

namespace Eval {
void init();
int evaluate(const Position& pos);  // from side-to-move's perspective, centipawns
}
