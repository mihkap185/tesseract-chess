"""Prototype Matching Network (PMN): training, validation, and top-10 initialization."""

from __future__ import annotations

import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping, Sequence

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from einops import rearrange

from .checkpoints import load_enrichment, load_maia2
from .chess_utils import create_elo_dict, get_all_possible_moves
from .model import FeedForward, MAIA2Model
from .personalization import initialize_personal_embeddings_from_prototypes


@dataclass(frozen=True)
class PMNConfig:
    history_length: int = 400
    width: int = 512
    layers: int = 2
    heads: int = 8
    head_dim: int = 64
    prototypes: int = 1_100


class HistoryNorm(nn.Module):
    """Normalize each CNN channel within a single player history."""

    def __init__(self, batchnorm: nn.BatchNorm2d, history_length: int):
        super().__init__()
        self.history_length = history_length
        self.eps = batchnorm.eps
        self.weight = nn.Parameter(batchnorm.weight.detach().clone())
        self.bias = nn.Parameter(batchnorm.bias.detach().clone())

    def forward(self, inputs: torch.Tensor) -> torch.Tensor:
        _, channels, height, width = inputs.shape
        histories = inputs.reshape(-1, self.history_length, channels, height, width)
        normalized = F.instance_norm(
            histories.transpose(1, 2),
            weight=self.weight,
            bias=self.bias,
            use_input_stats=True,
            eps=self.eps,
        )
        return normalized.transpose(1, 2).reshape_as(inputs)


def _normalize_per_history(module: nn.Module, length: int) -> None:
    for name, child in module.named_children():
        if isinstance(child, nn.BatchNorm2d):
            setattr(module, name, HistoryNorm(child, length))
        else:
            _normalize_per_history(child, length)


class Attention(nn.Module):
    def __init__(self, width: int, heads: int, head_dim: int):
        super().__init__()
        inner = heads * head_dim
        self.heads = heads
        self.scale = head_dim**-0.5
        self.norm = nn.LayerNorm(width)
        self.to_qkv = nn.Linear(width, inner * 3, bias=False)
        self.attend = nn.Softmax(dim=-1)
        self.dropout = nn.Dropout(0.1)
        self.to_out = nn.Sequential(nn.Linear(inner, width), nn.Dropout(0.1))

    def forward(self, inputs: torch.Tensor) -> torch.Tensor:
        query, key, value = self.to_qkv(self.norm(inputs)).chunk(3, dim=-1)
        query, key, value = map(
            lambda tensor: rearrange(
                tensor, "batch time (head dim) -> batch head time dim", head=self.heads
            ),
            (query, key, value),
        )
        weights = self.attend(query @ key.transpose(-1, -2) * self.scale)
        output = self.dropout(weights) @ value
        return self.to_out(
            rearrange(output, "batch head time dim -> batch time (head dim)")
        )


class Transformer(nn.Module):
    def __init__(self, config: PMNConfig):
        super().__init__()
        self.norm = nn.LayerNorm(config.width)
        # Keep attribute name `elo_layers` to match the released PMN checkpoint keys.
        self.elo_layers = nn.ModuleList(
            [
                nn.ModuleList(
                    [
                        Attention(config.width, config.heads, config.head_dim),
                        FeedForward(config.width, config.width, dropout=0.1),
                    ]
                )
                for _ in range(config.layers)
            ]
        )

    def forward(self, inputs: torch.Tensor) -> torch.Tensor:
        for attention, feed_forward in self.elo_layers:
            inputs = attention(inputs) + inputs
            inputs = feed_forward(inputs) + inputs
        return self.norm(inputs)


class PrototypeMatchingNetwork(nn.Module):
    def __init__(self, backbone: MAIA2Model, config: PMNConfig | None = None):
        super().__init__()
        self.config = config or PMNConfig()
        self.prototype_players: tuple[str, ...] | None = None
        self.cnn = backbone.chess_cnn
        _normalize_per_history(self.cnn, self.config.history_length)
        self.emb_matching_transformer = Transformer(self.config)
        board_width = backbone.cfg.vit_length * 8 * 8
        self.fc_concat = nn.Linear(board_width * 2, self.config.width)
        self.pos_embedding = nn.Parameter(
            torch.randn(1, self.config.history_length, self.config.width)
        )
        self.mlp = nn.Linear(self.config.width, self.config.prototypes)

    def forward(
        self, boards_before: torch.Tensor, boards_after: torch.Tensor
    ) -> torch.Tensor:
        batch, length = boards_before.shape[:2]
        if (
            length != self.config.history_length
            or boards_after.shape != boards_before.shape
        ):
            raise ValueError(
                "PMN expects matching before/after histories of its configured length"
            )
        before = self.cnn(boards_before.flatten(0, 1)).reshape(batch, length, -1)
        after = self.cnn(boards_after.flatten(0, 1)).reshape(batch, length, -1)
        inputs = torch.relu(self.fc_concat(torch.cat((before, after), dim=-1)))
        inputs = inputs + self.pos_embedding[:, :length]
        return self.mlp(self.emb_matching_transformer(inputs).mean(dim=1))


def load_pmn(
    path: str | Path, device: str | torch.device = "cpu"
) -> PrototypeMatchingNetwork:
    payload = torch.load(path, map_location="cpu", weights_only=True)
    if not isinstance(payload, Mapping):
        raise ValueError(f"Invalid PMN checkpoint: {path}")
    backbone = MAIA2Model(len(get_all_possible_moves()), create_elo_dict())
    model = PrototypeMatchingNetwork(backbone)
    state = {key: payload[key] for key in model.state_dict()}
    model.load_state_dict(state, strict=True)
    stored_players = payload.get("prototype_players")
    if isinstance(stored_players, (list, tuple)):
        model.prototype_players = tuple(str(player) for player in stored_players)
        if len(model.prototype_players) != model.config.prototypes:
            raise ValueError("PMN prototype player order has the wrong length")
    return model.to(device).eval()


