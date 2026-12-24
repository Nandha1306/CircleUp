# Project-Wide Instructions

## 1. Core Development Rules
- Follow the existing project architecture.
- Inspect only files relevant to the requested task.
- Avoid unnecessary repository-wide exploration.
- Never rewrite working code without a reason.
- Prefer minimal, targeted changes.
- Reuse existing utilities and components.
- Avoid unnecessary dependencies.
- Keep code readable: expand long signatures, conditions and nested objects across lines; separate logical steps with blank lines.
- Do not modify unrelated services or features.

## 2. Learning Requirements
- Update the matching learning guide whenever implementation, configuration, features or flows change.
- Keep learning material under `learning/`, organized by service or project area. These requirements apply throughout the project.
- Keep documentation focused on the actual changes.
- Do not rewrite entire guides for small changes.
- Explain unfamiliar TypeScript and framework concepts.
- Explain meaningful functions and important input-to-output flows.
- Explain both what the code syntax does and why the business logic and execution order are needed.
- Keep service lessons in numeric reading order with a README path, Previous/Next links and a before/after map when tasks extend an existing flow.
- In learning guides, place relevant actual code excerpts beside their explanations. Walk through meaningful blocks and unfamiliar syntax so the reader can follow the code and reasoning together; keep excerpts synchronized with source changes.
- Use simple, beginner-friendly language.
- Assume Nandha is new to TypeScript and Fastify: introduce syntax before using it, expand shorthand with equivalent beginner examples where helpful, and trace concrete values through the code. Separate language concepts, framework behavior and project business rules. Explain technical terms on first use.
- For incremental development, document the current approach, why it is used, its limitations, the planned replacement or extension, and the condition for making that change. Keep proposed decisions distinct from implemented behavior.
- When the planned change is implemented, update the same guide and relevant comments with the new behavior, migration impact and actual verification; remove stale present-tense claims instead of creating duplicate guides.

## 3. Code Comments
- Add comments only where they explain purpose, decisions or non-obvious behavior.
- Avoid obvious or repetitive comments.
- Keep existing comments accurate when code changes.

## 4. Learning Material
Include when relevant:
- Practical examples.
- Commands and expected results.
- Important troubleshooting steps.
- How to modify or extend the feature.
- Short exercises and interview questions.

Avoid repeating information already documented.

## 5. Documentation Organization
- Maintain README indexes.
- Keep service-specific guides organized.
- Link learning materials to actual source files.
- Update only documentation affected by the task.
- Keep setup instructions accurate.

## 6. Feature Implementation
Before coding:
1. Inspect relevant files.
2. Identify existing implementation and dependencies.
3. Provide a short plan for complex tasks.

During coding:
- Make focused changes.
- Preserve existing conventions.
- Avoid unnecessary refactoring.

After coding:
- Run relevant tests.
- Report modified files.
- Report verification results and limitations.

## 7. Honest Status
Clearly distinguish:
- Implemented behavior.
- Fixtures and mock data.
- Planned functionality.
- Verified results.
- Known limitations.

Never claim something is tested unless it was actually tested.

## 8. Completion Requirements
A task is complete only when:
- Implementation is correct.
- Relevant learning material is updated.
- Meaningful code comments are accurate.
- Relevant tests are verified.

## 9. Git Conventions
- Target all new pull requests at `release`, not `main`, unless Nandha explicitly requests a different target. This preference supersedes older delivery instructions about opening feature PRs to main.
Use task-appropriate branch prefixes:
- feat/
- fix/
- docs/
- refactor/
- test/

Avoid assistant branding in branch names.

## 10. Token Efficiency
- Apply token efficiency project-wide to every task: planning, implementation, tool use, reviews and chat.
- Default to brief progress updates and minimal final answers; expand only when requested or needed for correctness.
- Use targeted searches, bounded output and minimal relevant context; avoid redundant reads and tool calls.
- Keep detailed teaching in the matching learning guides while preserving their required explanations.
- Keep responses concise.
- Do not repeat project context unnecessarily.
- Avoid reading unrelated files.
- Avoid printing entire files when a small excerpt is sufficient.
- Do not generate duplicate documentation.
- Do not explain basic concepts repeatedly.
- Prefer incremental documentation updates.
- Read only task-relevant files and small excerpts.
- Show concise errors instead of full logs.
- Rerun focused tests while debugging; run the full suite once after fixes, repeating only when new changes or failures require it.
- Update learning material incrementally, keeping detailed code and logic explanations in the matching learning files.
- Keep chat summaries to 3 bullets or fewer.
- Ask before making major architectural changes.

## 11. Persistent Brain + Worker Workflow
- Apply throughout this repository and future project sessions, including all services, clients, migrations, tests, documentation and deployment configuration.
- Minimize Codex usage consumption while preserving correctness, security and existing architecture. Use native Codex agents only; no external orchestration, extra subscriptions or dependencies.
- Brain default: `gpt-6.1-sol`, Light (`low` reasoning). Worker default: `gpt-6-luna`, `low` reasoning. Project defaults live in `.codex/config.toml`; custom Worker instructions live in `.codex/agents/worker.toml`.
- Classify tasks before execution, without a verbose classification report. Simple fixes/configuration/docs: use the low-cost Worker alone where supported; otherwise complete directly without a separate planning/review cycle. Medium features/business logic/tests: one Worker implements, Brain performs focused review. Complex architecture/authentication/schema/cross-service/concurrency work: use the full workflow below.
- Brain owns requirements, relevant architecture analysis, technical decisions, acceptance criteria and final review. Worker implements precise instructions, updates learning material, runs relevant tests/lint/type checks and makes targeted corrections.
- For complex work: inspect relevant files, plan briefly, define acceptance criteria, delegate implementation, review the actual diff and automated checks, request targeted corrections if needed, then verify and report concisely.
- Use at most one Worker at a time; reuse it for related corrections. Workers must not spawn agents, independently redesign architecture, modify unrelated files or commit/push without user approval.
- Pass paths and precise instructions instead of complete source copies. Avoid duplicate analysis, unchanged-file rereads, broad scans and unnecessary agents. Review diffs with relevant context; prefer automated checks to repeated model reviews; summarize logs and inter-agent messages.
- Allow at most two correction rounds by default. If still unsuccessful, stop and report the blocker instead of continuing an expensive loop.
- Escalate reasoning only for demonstrated uncertainty, failed targeted verification or correctness/security risk. For complex tasks the default Brain cannot reliably resolve, use `gpt-6.2-sol`, starting at `low`, and raise effort only as needed. Return to defaults for subsequent ordinary tasks.
- Model switching is conditional on client support: use the model picker or supported CLI model/reasoning overrides for the Brain. Do not claim a live parent model changed through instructions alone. If explicit model selection is available only for a subagent, a bounded `gpt-6.2-sol` consultation may temporarily occupy the single agent slot after the Worker finishes; it must not spawn agents. Otherwise report the limitation.
- Verify availability and supported reasoning before changing models. If the requested model is unavailable, report it rather than silently substituting. Explicit user exceptions and higher-priority runtime instructions take precedence.
