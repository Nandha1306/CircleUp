import { readFileSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const headings = ['Summary', 'Story and acceptance evidence', 'Changes for consumers',
  'Validation', 'Risks and follow-up', 'Review'];
const checklist = ['Acceptance evidence recorded', 'Local pnpm check passed',
  'CI results reviewed', 'Secrets and personal data excluded from evidence'];

export function validateMetadata({ title = '', body = '' }) {
  const errors = [];
  if (title.length > 100 || !/^(feat|fix|docs|refactor|test|chore|ci|build|perf|revert)\([a-z][a-z0-9-]*\)!?: \S.{9,}$/.test(title.trim()) || title !== title.trim() || /[\r\n]/.test(title)) {
    errors.push('Title must use type(scope): descriptive summary (10+ summary characters; 100 characters total maximum).');
  }
  const clean = body.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n/g, '\n');
  const sections = [...clean.matchAll(/^## ([^\n]+)\n([\s\S]*?)(?=^## |$(?![\s\S]))/gm)];
  for (const heading of headings) {
    const matches = sections.filter((match) => match[1].trim() === heading);
    if (matches.length !== 1 || matches[0][2].trim().length < 20) {
      errors.push(`Include exactly one substantive "## ${heading}" section.`);
    }
  }
  if (/\b(TODO|TBD|TBC)\b|<[^>]+>|\b(fill (?:this|in)|replace (?:this|me)|insert here)\b/i.test(clean)) {
    errors.push('Replace unfinished placeholders with evidence or an explicit pending status.');
  }
  const story = sections.find((match) => match[1].trim() === 'Story and acceptance evidence')?.[2] ?? '';
  // Accept legacy workbook IDs, Stage A IDs and current project tracker stories.
  const storyPattern =
    /^Story:\s*(?:(?:NK|PV|MK|NV)-\d{2}\b|(?:NA|PA|MO|NI)-A\d{2}\b|(?:CU|APP-US)-\d{3}\b|Maintenance:\s*\S.{9,})/m;
  if (!storyPattern.test(story)) {
    errors.push('Story and acceptance evidence must include Story: <tracker ID> or Story: Maintenance: <reason>.');
  }
  const review = sections.find((match) => match[1].trim() === 'Review')?.[2] ?? '';
  if (!/^Reviewer:\s*@[a-z\d](?:[a-z\d-]{0,38})\b/im.test(review)) {
    errors.push('Review must name a peer using Reviewer: @GitHub-handle.');
  }
  for (const label of checklist) {
    if (!new RegExp(`^- \\[([ xX])\\] ${label}\\s*$`, 'm').test(review)) {
      errors.push(`Review must include the checkbox: ${label}.`);
    }
  }
  return errors;
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const requested = event.inputs?.pr_number ?? 0;
  const number = event.pull_request?.number ?? Number(requested);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error('PR number must be a non-negative integer.');
  if (!number) {
    console.log('No PR selected; format rule self-tests passed, PR metadata validation is not applicable.');
    return;
  }
  const response = await fetch(`${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/pulls/${number}`, {
    headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28' },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Cannot read PR #${number}: HTTP ${response.status}`);
  const pr = await response.json();
  if (pr.state !== 'open') throw new Error(`PR #${number} is not open.`);
  const errors = validateMetadata(pr);
  const summary = `## PR #${number} format\n\nHead: \`${pr.head.sha}\`\n\nMerge ref: \`refs/pull/${number}/merge\`\n\n${errors.length ? errors.map((error) => `- ${error}`).join('\n') : 'Title and description meet the required format.'}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
  else console.log(`PR #${number}: title and description format passed.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
