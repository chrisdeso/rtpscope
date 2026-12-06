# Development

Back to the [README](../README.md).

## Commands
| what | command |
|---|---|
| tests | `.venv/bin/pytest -q` |
| lint / format | `.venv/bin/ruff check . && .venv/bin/ruff format --check .` |
| types | `.venv/bin/basedpyright` |
| everything CI runs | `.venv/bin/pre-commit run --all-files && .venv/bin/pytest -q` |
| call server | `.venv/bin/python -m rtpscope.call.server [--host 0.0.0.0] [--port 8087] [--cert pem --key pem]` |
| experiment | `.venv/bin/python -m rtpscope.testbed.run --scenario loss-staircase` (see Testbed) |
| fault table + plots | `.venv/bin/python -m rtpscope.testbed.analyze --latest` (or a run folder) |
| browser e2e test | `RTPSCOPE_E2E=1 .venv/bin/pytest -q tests/test_testbed.py` (needs Chrome) |
| js tests | `node --test tests/` |
| H1 eval run | `.venv/bin/python scripts/run_eval.py all --profile bw` (see Adaptation) |
| python receiver | `.venv/bin/python -m rtpscope.receiver --room lab [--no-video --no-audio --csv runs/rx.csv]` |

Editor LSP: `.venv/bin/basedpyright-langserver` and `.venv/bin/ruff server`. `pyproject.toml` already points them at `.venv`.

## Workflow and rules
- `main` is always demoable and protected. Branch as `<area>/<short-desc>`, open draft PRs early, `Closes #N`.
- Conventional Commits for PR titles (`feat(call): ...`). PRs are squash merged, need 1 approving review, and CI (ruff, pytest and the node tests) must pass. Exception: merge PRs that bring in a teammate's commits with a merge commit, so their authorship survives.
- Log your work in `CONTRIBUTIONS.md`.
- Never commit pcaps, recordings, `runs/`, `.env` or `*.env`, keys or certs, or real IPs (use 192.0.2.x / 198.51.100.x / 203.0.113.x). `.gitignore` covers most of these.
- AI assistants: read this file, `CONTRIBUTING.md` and the module you're touching. Run the "everything CI runs" command before you call something done.
