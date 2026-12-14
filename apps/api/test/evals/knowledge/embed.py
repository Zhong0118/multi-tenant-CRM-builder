"""Offline only. Usage: python embed.py <local Qwen3-Embedding-0.6B directory> <output.json>."""
import json
import sys
from pathlib import Path

import torch
from transformers import AutoModel, AutoTokenizer

samples = json.loads(Path(__file__).with_name("samples.json").read_text(encoding="utf-8"))
texts = [*samples["documents"].values(), *(q[1] for q in samples["queries"])]
torch.set_num_threads(4)
tokenizer = AutoTokenizer.from_pretrained(sys.argv[1], local_files_only=True, padding_side="left")
model = AutoModel.from_pretrained(sys.argv[1], local_files_only=True, dtype=torch.float32).eval()

# Mirror the production input (bare query / original chunk, no prompt).
# With left padding, the final token is the last real token of every row.
vectors = {}
tokens = 0
with torch.inference_mode():
    for i in range(0, len(texts), 8):
        batch = texts[i:i + 8]
        inputs = tokenizer(batch, padding=True, return_tensors="pt")
        tokens += int(inputs["attention_mask"].sum())
        hidden = model(**inputs, use_cache=False).last_hidden_state[:, -1]
        rows = torch.nn.functional.normalize(hidden, dim=1)
        if rows.shape != (len(batch), 1024) or not torch.isfinite(rows).all():
            raise ValueError("Invalid embeddings")
        vectors.update(zip(batch, rows.tolist()))

with open(sys.argv[2], "x", encoding="utf-8") as output:
    json.dump(vectors, output, ensure_ascii=False, allow_nan=False)
print(f"{len(vectors)} inputs, {tokens} non-padding tokens")
