# CircleUp v2

**Current Stage A assignments** are in the [Excel tracker](CircleUp%20-%20Stage%20A%20Tracker%20-%20Scheduled.xlsx). Use its IDs and owners for the MVP. Nandha leads architecture, Identity, CI and Realtime. Pavi owns Groups and Location. Mohan owns Media and mobile. Niviya owns Rules, the web and admin shells, notification delivery and acceptance. The earlier PDF and Markdown allocations are planning history.

Start with the [six-page architecture and delivery PDF](CircleUp%20-%20Microservices%20Architecture%20and%20Delivery%20Plan.pdf). Page 2 covers technology choices, page 3 lists each service container and page 4 shows the Docker build and Compose setup.

CircleUp is a group-first app for web and mobile with a separate admin portal. This design uses independently built and deployed Node.js and TypeScript microservices. The four-person application team owns feature delivery, source control, PR review and GitHub Actions CI. The DevOps team or student owns deployed environments.

The [implementation guide](CircleUp%20-%20Implementation%20Guide.pdf) contains each owner's backlog on pages 1–4, logical data models on pages 5–7, events and API examples on pages 8–9, and wireframes and UI standards on pages 10–11. Update the [team tracker](06-task-tracker.md) during sprints. The [Valkey schemas](valkey-events.schema.json) include a sample for each event. [OpenAPI](openapi.json) includes parameter, JSON body and error examples.

## Build order

1. Review [requirements and acceptance criteria](01-requirements.md) against the [original brief](../Problem%20Statement%20-%20New%20Joinee%202027.docx).
2. Walk through the [use cases](02-use-cases.md) and review the [OpenAPI 3.1 contract](openapi.json) and [private gRPC contract](internal.proto). Open `openapi.json` in Swagger Editor or render it with Swagger UI.
3. Agree on the [microservice boundaries, ports, data flows and security](03-architecture.md).
4. Start the [Agile backlog and GitHub workflow](04-delivery.md) feature by feature. Each owner can build against fixtures and replace them with real peers at scheduled integration points.

5. Build the first four weeks from the [Stage A implementation plan](05-stage-a.md). Use the [printable plan](CircleUp%20-%20Stage%20A%20Build%20Plan.pdf), [complete handbook](CircleUp%20-%20Project%20Handbook.pdf) and [interactive flow guide](CircleUp%20-%20Flows.html) for planning and review.

## Source review

| Existing source | What v2 carries forward or revises |
| --- | --- |
| [Problem statement](../Problem%20Statement%20-%20New%20Joinee%202027.docx) | Full web, mobile and admin scope, seven named rules, performance targets, deployment evidence and live demo. |
| [Architecture and delivery plan](../docs/CircleUp%20-%20Microservices%20Architecture%20and%20Delivery%20Plan.pdf) | Eleven domain services, incremental delivery, service-owned data and threat model. Replaces FastAPI, Traefik and NATS with TypeScript services, APISIX and Valkey Streams. Moves operating environments to DevOps. |
| [MVP plan and work split](../docs/CircleUp%20-%20MVP%20Plan%20and%20Work%20Split.pdf) | Keeps an early identity, groups, rules, location and photo milestone and contract-first integration. Splits work to give each member a complete feature from the first sprint. |
| [Flows](../docs/CircleUp%20-%20Flows.html) | Carries forward product journeys and changes service routing, event delivery and ownership where v2 changes the architecture. |
| [Task workbook](../docs/CircleUp%20-%20Tasks.xlsx) | Uses earlier stories and completion criteria as inputs. V2 issue IDs and assignments are in the delivery plan. |
| [Python document generators](../docs/source) | These generate the previous planning artifacts. The provided workspace has no backend implementation, database migrations or Git checkout. Code and data migration steps therefore apply if an implementation is supplied. |

The API, ownership, sprint dates and product defaults are planning baselines. The requirements identify decisions that need confirmation before the corresponding acceptance tests can pass.
