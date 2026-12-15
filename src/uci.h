#pragma once
#include <string>

namespace UCI {
void loop(int argc, char** argv);
bool command(const std::string& line);  // false after "quit"
}
