# Builds the downloadable Mihir bot (a UCI engine). Networks, opening book and Tesseract's net are built in.
#   make                      -> ./mihir-bot for this computer
#   make ARCH=-march=x86-64-v3 EXE=mihir-bot-1.0.1-linux-x64-avx2 LDFLAGS="-pthread -static"
CXX     ?= clang++
EXE     ?= mihir-bot
ROOT    := $(abspath ../../..)
ARCH    ?= native
ifeq ($(ARCH),native)
ifeq ($(shell uname -m),arm64)
ARCHFLAG := -mcpu=native
else
ARCHFLAG := -march=native
endif
else
ARCHFLAG := $(ARCH)
endif
# -ffp-contract=off: no fused multiply-adds, so the network does its arithmetic exactly like the web build
CXXFLAGS ?= -std=c++20 -O3 $(ARCHFLAG) -DNDEBUG -ffp-contract=off -Wall -Wno-unused-parameter
CXXFLAGS += -DNNUE_HIDDEN=512 -DNNUE_KB=1 -DEMBED_NET=$(ROOT)/nets/default.nnue \
            -DRAPID_BIN=$(ROOT)/web/site/clone/rapid.bin -DENRICHED_BIN=$(ROOT)/web/site/clone/enriched.bin \
            -DCLONE_DATA=$(abspath clone.txt)
LDFLAGS ?= -pthread
SRC := $(filter-out $(ROOT)/src/main.cpp,$(wildcard $(ROOT)/src/*.cpp)) net.cpp mihir.cpp

$(EXE): $(SRC) clone.txt $(ROOT)/web/site/clone/rapid.bin $(ROOT)/web/site/clone/enriched.bin
	$(CXX) $(CXXFLAGS) $(SRC) -o $@ $(LDFLAGS)

clean:
	rm -f mihir-bot mihir-bot-*
.PHONY: clean
