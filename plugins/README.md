# AWOS Plugins

Claude Code plugins distributed through the AWOS marketplace.

## Installation

The AWOS marketplace is registered automatically when you install AWOS (`npx @provectusinc/awos`). Once registered, install plugins with:

```
/plugin install awos@awos-marketplace
```

To register the marketplace manually:

```
/plugin marketplace add provectus/awos
```

## Available Plugins

| Plugin                    | Commands                      | Description                                                                                                                                                                                                                                                                                |
| ------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **awos**                  | `/awos:ai-readiness-audit`    | Comprehensive AI readiness audit across scored dimensions — security, architecture, documentation, AI tooling, and more. See [awos/README.md](awos/README.md).                                                                                                                             |
| **better** (experimental) | `/better:implement`           | One-command implementation: splits the agreed spec into units, delegates each by path, checks every unit against its criteria and verifies the whole against the agreement before the spec is `Completed`; `run.md` is the resumable checkpoint. See [better/README.md](better/README.md). |
| **profiler**              | `/profiler:implement`         | Profiles `/awos:implement` runs from the session transcripts: where the wall-clock went, per-subagent rates, delegation chains, effort leaks, and a live watch that flags hung commands. See [profiler/README.md](profiler/README.md).                                                     |
| **evals** (experimental)  | `/evals:triage`, `/evals:run` | Evals from post-release bugs: finds the fixes that repaired a spec's code (git blame and `run.md`), keeps the ones the user triages as cases, and checks a context fix by regenerating the spec from the tree before it was written. See [evals/README.md](evals/README.md).               |
