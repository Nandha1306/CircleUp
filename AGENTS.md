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
- Keep responses concise.
- Do not repeat project context unnecessarily.
- Avoid reading unrelated files.
- Avoid printing entire files when a small excerpt is sufficient.
- Do not generate duplicate documentation.
- Do not explain basic concepts repeatedly.
- Prefer incremental documentation updates.
- Summarize changes in 5 bullets or fewer.
- Ask before making major architectural changes.
