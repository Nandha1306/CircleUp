import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateMetadata } from './pr-metadata.mjs';

const valid = {
  title: 'feat(media): reserve photo quota in PostgreSQL (MK-03)',
  body: `## Summary
Reserve photo quota transactionally before issuing an upload grant.
## Story and acceptance evidence
Story: MK-03 (partial). Concurrent reservations must stay within quota.
## Changes for consumers
Adds Media-owned tables; storage and authorization remain local fixtures.
## Validation
API tests pass. PostgreSQL integration verification is pending in CI.
## Risks and follow-up
Real authorization and binary uploads require later integration work.
## Review
Reviewer: @Niviya-SV
- [x] Acceptance evidence recorded
- [ ] Local pnpm check passed
- [ ] CI results reviewed
- [x] Secrets and personal data excluded from evidence
`,
};

test('accepts a complete description with honestly pending checks', () => {
  assert.deepEqual(validateMetadata(valid), []);
});

test('accepts maintenance work without inventing a feature story', () => {
  assert.deepEqual(
    validateMetadata({
      ...valid,
      body: valid.body.replace('Story: MK-03', 'Story: Maintenance: improve repository CI checks'),
    }),
    [],
  );
});

test('accepts the current fixed-deadline Stage A tracker IDs', () => {
  for (const id of ['NA-A01', 'PA-A01', 'MO-A01', 'NI-A01']) {
    assert.deepEqual(
      validateMetadata({ ...valid, body: valid.body.replace('Story: MK-03', 'Story: ' + id) }),
      [],
    );
  }
});

test('rejects invalid and overlong titles', () => {
  for (const title of [
    'MK-03: Add reservations',
    'feat: add reservations',
    'feat(Media): add reservations',
    'feat(media): x',
    `feat(media): ${'x'.repeat(100)}`,
    ` ${valid.title}`,
  ]) {
    assert.ok(validateMetadata({ ...valid, title }).some(error => error.startsWith('Title')));
  }
});

test('accepts current CU tracker IDs and related story references', () => {
  for (const id of ['CU-050', 'CU-051', 'CU-054', 'CU-119']) {
    assert.deepEqual(
      validateMetadata({
        ...valid,
        body: valid.body.replace('Story: MK-03', 'Story: ' + id),
      }),
      [],
    );
  }

  assert.deepEqual(
    validateMetadata({
      ...valid,
      body: valid.body.replace('Story: MK-03', 'Story: CU-050, CU-051 and CU-054'),
    }),
    [],
  );
});

test('accepts APP user story IDs and related story references', () => {
  for (const id of ['APP-US-023', 'APP-US-024']) {
    assert.deepEqual(
      validateMetadata({
        ...valid,
        body: valid.body.replace('Story: MK-03', 'Story: ' + id),
      }),
      [],
    );
  }

  assert.deepEqual(
    validateMetadata({
      ...valid,
      body: valid.body.replace('Story: MK-03', 'Story: APP-US-023 and APP-US-024'),
    }),
    [],
  );
});

test('rejects malformed CU tracker IDs', () => {
  for (const id of ['CU-50', 'CU-0500', 'CU-ABC', 'CU-050suffix']) {
    assert.ok(
      validateMetadata({
        ...valid,
        body: valid.body.replace('Story: MK-03', 'Story: ' + id),
      }).some(error => error.startsWith('Story and acceptance evidence')),
    );
  }
});

test('rejects blank template and placeholder-only descriptions', () => {
  const body = readFileSync(
    new URL('../../.github/PULL_REQUEST_TEMPLATE.md', import.meta.url),
    'utf8',
  );

  assert.ok(validateMetadata({ ...valid, body }).length > 0);

  assert.ok(
    validateMetadata({
      ...valid,
      body: valid.body.replace('Reserve photo quota', 'TODO Reserve photo quota'),
    }).some(error => error.includes('placeholders')),
  );
});

test('rejects missing and duplicate sections', () => {
  assert.ok(
    validateMetadata({ ...valid, body: valid.body.replace('## Validation', '## Other') }).some(
      error => error.includes('Validation'),
    ),
  );

  assert.ok(
    validateMetadata({
      ...valid,
      body: `${valid.body}\n## Summary\nDuplicate summary text is not allowed.\n`,
    }).some(error => error.includes('Summary')),
  );
});

test('requires a story, reviewer and review checklist', () => {
  for (const [before, after, expected] of [
    ['Story: MK-03', 'Story: unknown', 'Story:'],
    ['Reviewer: @Niviya-SV', 'Reviewer: pending', 'Reviewer:'],
    ['- [ ] CI results reviewed', 'CI results are pending', 'checkbox'],
  ]) {
    assert.ok(
      validateMetadata({ ...valid, body: valid.body.replace(before, after) }).some(error =>
        error.includes(expected),
      ),
    );
  }
});

test('ignores guidance comments and accepts Windows line endings', () => {
  assert.deepEqual(
    validateMetadata({
      ...valid,
      body: `<!-- TODO template guidance -->\n${valid.body}`.replaceAll('\n', '\r\n'),
    }),
    [],
  );
});
