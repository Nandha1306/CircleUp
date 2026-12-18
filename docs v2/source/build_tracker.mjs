// Generate the deadline workbook from task data. Actuals stay editable and blank
// until an owner records evidence. Excel formulas aggregate only these rows.
import fs from 'node:fs/promises';
import { Workbook, SpreadsheetFile } from '@oai/artifact-tool';

const root = 'docs v2';
const tasks = [
  ...JSON.parse(await fs.readFile(root + '/source/stage-a-tasks.json', 'utf8')),
  ...JSON.parse(await fs.readFile(root + '/source/devops-tasks.json', 'utf8')),
];
const lastTaskRow = tasks.length + 1;
const peer = {Nandha:'Pavi', Pavi:'Mohan', Mohan:'Niviya', Niviya:'Nandha', Ishwarya:'Nandha'};
const prForTask = {'PA-A01':1,'PA-A02':1,'MO-A02':2,'NI-A02':3};
const prUrl = number => 'https://github.com/Nandha1306/CircleUp/pull/' + number;
const book = Workbook.create({ defaultFont: 'Calibri' });
const owners = ['Nandha', 'Pavi', 'Mohan', 'Niviya', 'Ishwarya'];
const states = ['To do', 'In progress', 'In review', 'Blocked', 'Done'];
const serial = day => Date.UTC(2026, 11, day) / 86400000 + 25569;
const letter = index => String.fromCharCode(65 + index);

// Tables provide native Excel filter controls. Finite ranges keep formulas and
// data validation scoped to the planned sprint.
function addSheet(name, headers, rows, widths) {
  const sheet = book.worksheets.add(name);
  const end = letter(headers.length - 1);
  const range = sheet.getRange('A1:' + end + (rows.length + 1));
  range.values = [headers, ...rows];
  range.format.font = { name: 'Calibri', size: 11, color: '#233649' };
  range.format.wrapText = true;
  range.format.rowHeight = 63;
  range.format.verticalAlignment = 'center';
  widths.forEach((width, i) => {
    sheet.getRange(letter(i) + '1:' + letter(i) + (rows.length + 1)).format.columnWidth = width;
  });
  for (let row = 2; row <= rows.length + 1; row += 2) {
    sheet.getRange('A' + row + ':' + end + row).format.fill = '#EAF2F7';
  }
  const header = sheet.getRange('A1:' + end + '1');
  header.format.fill = '#0F3D5E';
  header.format.font = { bold: true, color: '#FFFFFF', size: 11 };
  header.format.rowHeight = 34;
  sheet.freezePanes.freezeRows(1);
  sheet.showGridLines = false;
  sheet.tables.add('A1:' + end + (rows.length + 1), true, name.replaceAll(' ', '') + 'Table').showFilterButton = true;
  return sheet;
}

addSheet('Read Me', ['Topic', 'Working agreement'], [
  ['Deadline', 'Stage A ends 21 Dec 2026 at proposed 18:00 IST checkpoint. Plan includes weekend work. Stage B ends 4 Jan 2027 provisionally. Confirm the corrected year with Nandha.'],
  ['Owners', 'Nandha owns Identity and Realtime. Pavi owns Groups and Location. Mohan owns Media and mobile. Niviya owns web/admin, Notifications and acceptance. Every domain owner implements local policy and admin endpoints. Ishwarya owns staging, stores, trust, deployments, alerts, backups and recovery.'],
  ['Estimates', 'Task dates are estimates, not reported actuals. Each developer has 26 estimated hours; Ishwarya has 23 hours plus review and contingency. Daily dates assume capacity is confirmed on 18 Dec.'],
  ['Update', 'Filter Stage A Tasks by owner or date. Fill actual dates, status, issue, branch, PR, evidence and blocker. Create your own feature branch. One coordinator reconciles workbook edits to avoid binary conflicts.'],
  ['Agile', '09:00 daily stand-up; 17:30 integration review. Raise blockers immediately. Same-day PR review. One active story per developer.'],
  ['Done', 'Acceptance passes on the real integration, required CI passes and independent reviewer approves. A fixture demonstration is early evidence; real-provider gaps stay Pending.'],
  ['Archive', 'Previous schedules are in archive/before-service-owned-policies. Any prior progress must be reconciled with its evidence. Existing PRs are mapped as partial work in review. They do not establish complete task acceptance; do not infer actual start dates from PR creation dates.'],
], [23, 115]);

const headers = ['ID','Owner','Task','Implementation details','Estimate hours','Expected start date','Actual start date','Expected end date','Actual end date','Status','Acceptance and evidence','Dependency or fixture','Reviewer','Issue','Branch','PR','Blocker and next action'];
const taskSheet = addSheet('Stage A Tasks', headers, tasks.map(t => [
  t.id, t.owner, t.task, t.details, t.hours, serial(t.day), null, serial(t.day), null, prForTask[t.id] ? 'In review' : 'To do', t.evidence, t.dependencies,
  peer[t.owner], '', '', prForTask[t.id] ? prUrl(prForTask[t.id]) : '', prForTask[t.id] ? 'Existing partial increment. Reconcile the remaining criteria in PR Review tab.' : '',
]), [13,15,35,64,12,21,21,21,21,18,52,37,14,14,30,32,42]);
for (const column of ['F','G','H','I']) {
  taskSheet.getRange(column + '2:' + column + lastTaskRow).setNumberFormat('dd mmm yyyy');
}
for (const column of ['G','I','J','N','O','P','Q']) {
  taskSheet.getRange(column + '2:' + column + lastTaskRow).format.fill = '#FFF2CC';
}
taskSheet.getRange('J2:J' + lastTaskRow).dataValidation = { rule: { type: 'list', values: states } };
taskSheet.freezePanes.freezeColumns(2);

const summary = addSheet('Summary', ['Owner','Tasks','Done','Estimate hours','Done hours','Complete','Blocked'], owners.map(o => [o,null,null,null,null,null,null]), [17,12,12,20,18,15,15]);
const ranges = col => "'Stage A Tasks'!$" + col + '$2:$' + col + '$' + lastTaskRow;
for (let row = 2; row <= owners.length + 1; row++) {
  const owner = ranges('B') + ',A' + row;
  summary.getRange('B' + row + ':G' + row).formulas = [[
    '=COUNTIF(' + owner + ')',
    '=COUNTIFS(' + owner + ',' + ranges('J') + ',"Done")',
    '=SUMIF(' + owner + ',' + ranges('E') + ')',
    '=SUMIFS(' + ranges('E') + ',' + owner + ',' + ranges('J') + ',"Done")',
    '=IFERROR(E' + row + '/D' + row + ',0)',
    '=COUNTIFS(' + owner + ',' + ranges('J') + ',"Blocked")',
  ]];
}
summary.getRange('F2:F' + (owners.length + 1)).setNumberFormat('0%');

addSheet('PR Review', ['PR','Owner','Mapped tasks','Recommendation','Required follow-up','Verification boundary'], [
 [prUrl(1),'Pavi','PA-A01; PA-A02; PA-A03','Keep open; fix and continue','Fix Groups Docker install scope for pg and cors, database-aware readiness, migrations and integration evidence; complete local group policies.','PR body and targeted diff inspected. Reported hosted image failure; full database behavior not independently reproduced this turn.'],
 [prUrl(2),'Mohan','MO-A02; MO-A03','Keep open; preserve existing work','Independently run quota/concurrency DB suite; reconcile real auth/membership, owned media policy and current readiness probe test. Upload handler remains later work.','PR reports passing hosted CI and peer approval. Database proof remains author-reported; approval predates revised foundation.'],
 [prUrl(3),'Niviya','NI-A02 partial; inbox foundation','Keep open; align endpoint and delivery scope','Fix pg Docker dependency scope and DB readiness. Align /notifications to /v1/notifications, add auth/denial/pagination tests and implement OTP/invite worker separately.','PR body and targeted diff inspected. Reported hosted image failure; current route lacks fresh independent review.'],
 ['Foundation PR','Nandha','Gateway, CI, service-owned policy contracts','Review and merge the updated foundation first','Once it reaches main, each author merges main into their existing branch, resolves conflicts, reinstalls lockfile and reruns CI.','The current foundation changes are local and uncommitted.'],
], [49,15,30,36,83,75]);
const gates = [
  ['18 Dec', 'Fixture review', 'All owners', 'Domain policies agreed; each service can demonstrate its contract.', 'Pending'],
  ['19 Dec', 'Core integration', 'Nandha and Pavi', 'Real login, membership, invitation, upload and domain policy writes.', 'Pending'],
  ['20 Dec', 'Integrated candidate', 'All owners and Ishwarya', 'Web and Android, location, thumbnails, downloads and admin changes.', 'Pending'],
  ['21 Dec 13:00', 'Regression', 'All owners', 'Concurrency, authorization, limits and timed evidence recorded.', 'Pending'],
  ['21 Dec 15:00', 'Candidate freeze', 'Nandha and Ishwarya', 'Record SHA, CI run, tested digests and open defects.', 'Pending'],
  ['21 Dec 18:00', 'Stage A decision', 'Niviya, Ishwarya and all owners', 'Two-platform demo and criterion-by-criterion decision.', 'Pending'],
];
addSheet('Acceptance', ['When','Gate','Owner','Evidence','Result'], gates, [23,30,24,86,17]);
addSheet('Policy Ownership', ['Service','Owner','Local responsibility','Admin route'], [
  ['Identity','Nandha','Registration ages, admin audit and versioned validation','/v1/admin/policies/identity'],
  ['Groups','Pavi','Group size and joining ages; final-seat transaction','/v1/admin/policies/groups'],
  ['Location','Pavi','Share duration, consent, expiry and enabled switch','/v1/admin/policies/location'],
  ['Media','Mohan','Image size, quota and enabled switch','/v1/admin/policies/media'],
  ['Calls','Nandha','Stage B participant cap and duration','/v1/admin/policies/calls'],
  ['Expenses','Mohan','Stage B exact balances and availability','/v1/admin/policies/expenses'],
  ['Events','Niviya','Stage B reminder policy and availability','/v1/admin/policies/events'],
], [18,16,78,46]);
addSheet('Git Workflow', ['Step','Team action'], [
  ['Branch','Pull current main and create your own story branch. Track the actual branch in Stage A Tasks.'],
  ['PR','Link story and issue, note contracts/migrations and attach test and UI evidence.'],
  ['Review','Pavi reviews Nandha, Mohan reviews Pavi, Niviya reviews Mohan, Nandha reviews Niviya and Ishwarya. Request affected consumers for shared contracts.'],
  ['Merge','Reviewer merges after passing CI and resolved comments. Nandha coordinates peer-approved release promotion.'],
  ['Recovery','Use tested tags, image digests and revert PRs. Reconcile database compatibility before deployment rollback.'],
], [20,120]);
const screenRows = [
  ['Sign in and signup','Web and Android','Niviya / Mohan'],
  ['Groups, invite and members','Web and Android','Pavi'],
  ['Map, permission and stop','Web and Android','Pavi / Mohan'],
  ['Album, upload and download','Web and Android','Mohan'],
  ['MFA and domain policy editor','Admin','Niviya'],
].map(row => [...row,'Pending','Pending','Pending','Pending','']);
const ui = addSheet('UI Checks', ['Screen','Platform','Owner','With data','Empty','Denied','Offline','Evidence'], screenRows, [34,24,27,17,17,17,17,44]);
ui.getRange('D2:G6').dataValidation = { rule: { type: 'list', values: ['Pending','Pass','Fail'] } };
await fs.mkdir('.tmp', { recursive: true });
const preview = await book.render({ sheetName: 'Summary', range: 'A1:G6', scale: 1, format: 'png' });
await fs.writeFile('.tmp/deadline-summary.png', new Uint8Array(await preview.arrayBuffer()));
await (await SpreadsheetFile.exportXlsx(book)).save(root + '/CircleUp - Stage A - Team and DevOps.xlsx');
