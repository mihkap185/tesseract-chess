CXX      ?= clang++
EXE      ?= tesseract
ARCH     ?= native
ifeq ($(ARCH),native)
ifeq ($(shell uname -m),arm64)
ARCHFLAG := -mcpu=native
else
ARCHFLAG := -march=native
endif
else
ARCHFLAG := $(ARCH)
endif
CXXFLAGS ?= -std=c++20 -O3 -flto $(ARCHFLAG) -DNDEBUG -Wall -Wextra -Wno-unused-parameter
LDFLAGS  ?= -flto -pthread

HIDDEN ?= 512
KB     ?= 1
BUILD  ?= build
CXXFLAGS += -DNNUE_HIDDEN=$(HIDDEN) -DNNUE_KB=$(KB)
NET  ?= nets/default.nnue
ifneq ($(wildcard $(NET)),)
CXXFLAGS += -DEMBED_NET=$(abspath $(NET))
endif

SRC  := $(wildcard src/*.cpp)
OBJ  := $(SRC:src/%.cpp=$(BUILD)/%.o)
DEP  := $(OBJ:.o=.d)

all: $(EXE)

$(EXE): $(OBJ)
	$(CXX) $(CXXFLAGS) $(OBJ) -o $@ $(LDFLAGS)

$(BUILD)/%.o: src/%.cpp | $(BUILD)
	$(CXX) $(CXXFLAGS) -MMD -MP -c $< -o $@

$(BUILD):
	mkdir -p $(BUILD)

debug:
	$(MAKE) CXXFLAGS="-std=c++20 -O1 -g -fsanitize=address,undefined -Wall -Wextra -Wno-unused-parameter" LDFLAGS="-fsanitize=address,undefined -pthread" EXE=tesseract-debug

clean:
	rm -rf build $(EXE) tesseract-debug

-include $(DEP)
.PHONY: all clean debug

train: tools/train.cpp
	$(CXX) -std=c++20 -O3 -mcpu=native -ffast-math -DNDEBUG -DHIDDEN=$(HIDDEN) -DKBUCKETS=$(KB) tools/train.cpp -o train$(if $(filter-out 512,$(HIDDEN)),$(HIDDEN))$(if $(filter-out 1,$(KB)),_kb$(KB)) -pthread

match: tools/match.cpp src/bitboard.cpp src/position.cpp src/nnue.cpp
	$(CXX) -std=c++20 -O2 -DNDEBUG tools/match.cpp src/bitboard.cpp src/position.cpp src/nnue.cpp -o match -pthread
