# 01 - Brain and Worker configuration

Previous: [Area index](README.md). Next: none.

## Before and after

Before: the personal Codex config already selected GPT-6.1 Sol/low, but this repository had no project config or custom Worker file. The supplied workflow preferred GPT-6.2 Sol/medium as Brain. After: persistent project defaults select GPT-6.1 Sol/low as Brain and GPT-6 Luna/low as Worker; GPT-6.2 Sol is a conditional escalation. Existing project instructions remain in place.

## Settings and execution order

Actual code from [project config](../../.codex/config.toml):

```toml
model = "gpt-6.1-sol"
model_reasoning_effort = "low"

[agents]
enabled = true
max_concurrent_threads_per_session = 1
default_subagent_model = "gpt-6-luna"
default_subagent_reasoning_effort = "low"
```

TOML is a settings format: `key = value` assigns a value; quotes mark text, `true` enables a setting, and `[agents]` groups agent settings. The model is the Brain default. `low` is the configuration value for Light reasoning. The concurrency limit excludes the Brain and allows one open subagent. Defaults for subagents avoid inheriting a more expensive Brain model accidentally.

The [Worker file](../../.codex/agents/worker.toml) defines:

```toml
name = "worker"
description = "Implement a narrowly scoped task and run relevant checks with minimal usage."
model = "gpt-6-luna"
model_reasoning_effort = "low"
```

`name` identifies the agent and overrides the built-in Worker with that name. `description` explains when to use it. The following `developer_instructions` multiline string in the actual file defines its scope, checks and reporting rules. Custom agent model settings take precedence over spawn/default settings, so this Worker stays at low; if a harder task needs escalation, return it to the Brain rather than retrying indefinitely.

Codex loads trusted project settings, reads applicable [AGENTS.md](../../AGENTS.md), then follows its task routing. For example: a variable rename needs one direct execution; an endpoint needs Worker implementation plus focused Brain review; an authorization change needs a plan, acceptance criteria, implementation and review. Stop after two unsuccessful correction rounds. A difficult unresolved complex task can move to GPT-6.2 Sol/low; increase reasoning only when evidence warrants it.

## Future sessions and limitations

Start Codex in this trusted repository; no repeated workflow prompt is required. Root instructions cover every area unless superseded by higher-priority instructions or an explicit user exception. Explicit client choices and closer project configuration can override defaults. Existing chats may retain their selected model: choose GPT-6.1 Sol/Light in the picker or start a fresh project session. These files do not reconfigure unrelated projects, alter security permissions or guarantee cloud clients consume local configuration.

For a CLI escalation, use the supported model/reasoning flags shown by `codex --help` for the installed version (or the model picker). Automatic parent model switching is an instruction, not an executable routing engine. If only subagent overrides are available, a short Sol consultation may use the one agent slot after the Worker finishes; otherwise report the limitation. No additional agent or framework is installed for automatic switching.

## Verification and maintenance

Availability was checked against the runtime model list and installed model catalog: all three requested IDs advertise low reasoning. Installed CLI: 0.179.0. Python `tomllib` parsed both files and assertions verified model IDs, low reasoning, Worker name and concurrency. `git diff --check` passed. A native read-only delegation using explicit GPT-6 Luna/low overrides successfully read the files and confirmed one Worker/two correction rounds. This verifies delegation, not automatic custom-role discovery or inference on both Sol models.

`codex doctor --summary --ascii --no-color` reported configuration loaded. The overall diagnostic exited 1 due to state-database integrity-check failures and unreachable update/runtime CDN; sandbox provisioning and WebSocket warnings were also reported in this restricted execution. These results do not establish database corruption or a configuration error. Custom-role auto-discovery and new-session instruction delivery remain unverified. An attempted `--strict-config features list` check was rejected because that subcommand does not support strict mode. No application tests were run for these configuration-only changes.

On another machine, check model availability before using these defaults. If settings are ignored, confirm project trust, working directory and explicit model overrides. Keep this guide synchronized when changing the two TOML files. The `learning/` directory is currently ignored by Git; force-add these specific guides if publishing them is intended.

Official references checked for this change: [configuration](https://learn.chatgpt.com/docs/config-file/config-reference), [custom agents](https://learn.chatgpt.com/docs/agent-configuration/subagents), and [loading/precedence](https://learn.chatgpt.com/docs/config-file/config-basic). Model availability and client support can change; recheck before future configuration changes. These are defaults and bounded workflow rules, not a measured guarantee of usage savings.

Exercise: explain why a simple rename should avoid a separate Brain review. Interview question: why does a custom Worker need an explicit reasoning value when its model differs from its parent?
