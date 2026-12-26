# Approved UI baseline

[Client index](README.md)

The user supplied these authoritative prototypes. Both were opened and visually inspected on 21 December 2026 during release integration.

- [Desktop web prototype: profile start](https://www.figma.com/proto/kBJb5EJ8GMs2Zp8msJ6cSO/CircleUp-%E2%80%94-Beige---Black-%7C-Product-UI---Prototype?node-id=2-714&starting-point-node-id=4%3A63). Home and My circles were also inspected through its navigation.
- [Mobile welcome prototype](https://www.figma.com/proto/kBJb5EJ8GMs2Zp8msJ6cSO/CircleUp-%E2%80%94-Beige---Black-%7C-Product-UI---Prototype?node-id=4-93&starting-point-node-id=4%3A93).

The desktop shows a dark left sidebar, beige background and selected navigation, rounded light cards, black feature panels and circleup. branding. The mobile welcome shows the same beige/black palette and rounded feature cards. No separate admin design was supplied.

The [web member stylesheet](../../apps/web/member.css) applies these observed colors and shell structure to real member screens. The [mobile login shell](../../apps/mobile/features/auth/LoginShell.tsx) uses the observed black welcome panel and feature rows with the same palette; group, album and location cards also use those colors while preserving authentication and permission logic. Existing business components remain reused. Detailed screen parity and device validation remain incomplete; these source observations do not constitute acceptance of every screen.

Prototype sample people/groups are design examples. The application must show actual service results and honest loading/empty/error states. Feature implementation has advanced since this baseline was recorded; use the matching service/client guides and the [current release regression record](02-release-regression.md) for verified behavior and remaining acceptance. This design reference does not establish full feature or device completion.
