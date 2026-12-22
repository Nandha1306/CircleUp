# How to learn a feature

Use one feature at a time. Before running it, describe what input it receives and what result you expect. Then read the code in request order rather than alphabetically.

## Standard lesson contents

Each numbered lesson should contain:

1. Purpose and a concrete user example.
2. Prerequisites, with unfamiliar TypeScript/framework terms explained.
3. A diagram or ordered request/data flow.
4. A file map linking to actual source.
5. A walkthrough of every meaningful function/block: inputs, outputs, decisions and side effects.
6. Relevant syntax explained with small examples, including types, imports, promises and async/await.
7. Configuration, validation, security boundaries, persistence and error paths.
8. Design decisions, assumptions and alternatives with their trade-offs.
9. Commands, expected results, actual verification and remaining limitations.
10. Common failures and how to diagnose them.
11. A concrete modification tutorial and a small independent exercise.
12. Questions to answer aloud about how the feature works.

Name lessons in reading order, for example 01-email-otp.md and 02-registration-policy.md. Link them from the area's README.

Explain code and logic together: what a statement does, why the feature needs it, what input becomes what output, what state changes and what happens on failure. Keep actual excerpts next to the explanation. Repeated language syntax can link to the area's foundation lesson. Use Previous/Next navigation and a change map when one task extends another, so historical fixtures are not mistaken for current behavior.

## Practice loop

Read the explanation, predict the behavior, run the example, change one thing, run the relevant tests and explain why the result changed. Keep exercise changes on a separate practice branch if they are not intended for the feature PR.

You should eventually be able to trace input to output, explain why a validation exists, identify where to change behavior and add a test that catches a mistake. Ask for clarification whenever a lesson uses a term it has not explained.

