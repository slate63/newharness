# 0001: Milestone 0 proof results

Date: 2026-12-21. Machine: Apple M1 Max, 64 GB. Container host: Docker 29.5.2 in a Colima VM, Ubuntu 24.04, kernel 6.8, with AppArmor. Model program on the Mac: llama.cpp build 12774.

| Proof | Result | Consequence |
|---|---|---|
| Prompt cache through a connection, container to llama.cpp on the Mac | **Pass.** At least 99.3% of the prompt cached on every turn; counts reported; state saves, erases and restores | Reference backend confirmed |
| Naming and deleting saved state on an outside llama.cpp server | **Partly.** Files can be named, but there is no call to delete one | Save and restore is off for outside connections, as the spec's fallback says |
| The same through LM Studio | Cache is reused (18 s, then 2 to 3 s a turn) but never reported | Labelled "cache not confirmed" |
| The same through Ollama | **Not measured**: Ollama is not installed on this machine | Labelled "cache not confirmed" |
| Linux sandbox inside the container | **Pass on this host, but not with the seccomp grant alone.** See 0002 | AppArmor hosts need our AppArmor profile loaded |
| Only the network helper can reach out | **Pass** with a user and network namespace around the core | Two-container layout not needed |
| The core starts sandboxed children from its own confinement | **Pass** | Entry point does not start them |
| The client's address inside the container | **Fail.** Every browser appears as Docker's gateway | Per-account limiting only, unless a trusted proxy is named |
| Frame isolation | **Chromium passes in full. Firefox and WebKit pass except for WebRTC**, which reaches another host | Model-written page scripts run only in Chromium 161 or later. See 0003 |
| Sign-in cookie on `localhost` without a certificate | **Pass** in Chromium, Firefox and WebKit | No local certificate step |
| Constrained output on the pinned build | **Pass**, 20 of 20 per request, on both chat models | Used where the backend is llama.cpp |
| MCP library speaks both generations | **Pass** against the three servers in `tests/fixtures/mcp` | No handshake code of our own |
| Document-skill licence | **Pass.** `docx`, `pdf`, `pptx` and `xlsx` in github.com/anthropics/skills are Apache-2.0 (licence file read 2026-12-21) | May be bundled with notices, once each is shown to run offline in the image |
| Chat-tier conformance | Qwen3.6 35B A3B and Gemma 4 E4B both pass every row | Both may be defaults |

## Catalogue measurements

*The catalogue was removed with the built-in engine; see [0008](0008-no-built-in-engine.md). The measurements stand for the models themselves.*

| Model | File | KV cost per 1,000 tokens | Prompt processing | Generation |
|---|---|---|---|---|
| Qwen3.6 35B A3B, UD-Q4_K_M | 22.1 GB | 20.5 MB | 611 tokens/s (32k prompt) | 43.7 tokens/s |
| Gemma 4 E4B, Q4_K_M | 5.0 GB | 17.7 MB | 829 tokens/s (14k prompt) | 50.6 tokens/s |

Re-processing 30,000 tokens takes about 50 seconds on the default model, inside the 60 second target.

Not measured, and so not offered as defaults: Qwen4 35B A3B, Qwen3.8 27B, Gemma 4 12B, 26B and 31B.

## Not run

- No plain x86-64 Linux host was available. The sandbox proof is on arm64 Linux in a VM. The spec asks for both.
