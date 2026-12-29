@AGENTS.md

# Development Instructions

For Claude Code, the strategy and workflow below replace AGENTS.md section 11, which configures Codex. All other AGENTS.md rules still apply.

## Brain + Worker Strategy

- **Brain (Opus):** Requirements, architecture, planning, code review, security review, and final validation.
- **Primary Worker (AGY/Gemini):** Automatically delegate implementation using `.claude/commands/delegate.md`.
- **Fallback Worker (Sonnet):** Handle implementation when AGY reaches its quota or becomes unavailable.
- **Haiku:** Use only for simple, repetitive, low-risk tasks.
- Escalate complex or unresolved tasks to Opus.
- Use supported model-specific subagents for delegation.
- Do not require explicit `/delegate` commands.

## Code Quality

- Write clean, modular, maintainable, and readable code.
- Follow existing architecture and coding conventions.
- Use meaningful names, proper indentation, and sufficient whitespace.
- Add meaningful comments explaining complex logic, business rules, and important decisions.
- Avoid unnecessary complexity, duplication, and overengineering.

## Security & Testing

- Never compromise security, correctness, or code quality to save tokens.
- Ensure proper validation, authorization, error handling, and secure data handling.
- Never hardcode secrets or bypass security restrictions.
- Write appropriate tests covering success, failure, and edge cases.
- Run relevant tests, linting, type checks, and builds.
- Never claim unverified tests have passed.

## Workflow

- Brain plans → Worker implements → Brain reviews → Worker corrects.
- Allow a maximum of three review rounds before escalation.
- Preserve existing changes and avoid modifying unrelated files.
- Retain sandbox and file-specific permissions.
- Never commit or push without approval.
- Report models used, changes made, test results, and unresolved issues.

**Optimize token usage, never engineering quality.**
