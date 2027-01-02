import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { InlineDetailPanel, type DetailPanelComponent } from '../member-ui/DetailPanel';
import { memberName } from '../member-ui/names';
import { createExpenseApi } from './api';
import { ExpenseController } from './controller';
import { currencyMinor, expenseInput, formatCurrency, formatInputAmount, type ExpenseDraft } from './form';
import type { Expense, ExpenseInput, ExpenseMember, Settlement, Split } from './model';
import { TeacherSplit } from './TeacherSplit';
import { createParentPaymentApi, parentPaymentKey, type LinkedParent, type ParentPayment } from './parent-payments-api';

/** The visual controls each platform passes in. */
export type ExpenseControls = {
  Heading?: ComponentType<{ text: string; amount?: boolean }>;
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Field: ComponentType<{
    label: string;
    value: string;
    change: (value: string) => void;
    numeric?: boolean;
  }>;
  Line: ComponentType<{ text: string }>;
};

/** Controls plus the group and signed-in session the expenses panel works for. */
export type GroupExpensesProps = ExpenseControls & {
  origin: string;
  groupId: string;
  members: ExpenseMember[];
  session: MemberSessionAccess;
  /** Rises when the circle's live connection reports a change. */
  version?: number;
  /** Arrange the parts on a wide screen; without it they stack. */
  Layout?: ComponentType<MoneyParts>;
  /** Present the settlement confirmation on the platform's dialog or sheet. */
  Confirmation?: DetailPanelComponent;
  /** Present payment reviews and parent requests in a platform panel. */
  PaymentPanel?: DetailPanelComponent;
};

/** The pieces of the expenses panel, for a platform that arranges them itself. */
export type MoneyParts = {
  status: React.ReactNode;
  currency?: string;
  selfId: string;
  name: (id: string) => string;
  balances: { userId: string; netMinor: string }[];
  payments: { fromUserId: string; toUserId: string; amountMinor: string }[];
  settle: React.ReactNode;
  history: React.ReactNode;
  expenses: React.ReactNode;
  add: React.ReactNode;
  /** Optional expense detail view (8.1-8.3) shown in place of the money home. */
  detail?: React.ReactNode;
  detailTitle?: string;
  closeDetail?: () => void;
  detailBusy?: boolean;
};

/** Label a person in expenses and payments; the signed-in member reads as "You". */
export function expenseMemberName(members: ExpenseMember[], selfId: string, id: string): string {
  if (id === selfId) return 'You';
  if (members.some(member => member.userId === id && member.role === 'past')) {
    return `Past member (${id.slice(0, 4)})`;
  }
  if (members.some(member => member.userId === id)) return memberName(members, id);

  // Old expenses can name people who left; the short id keeps them apart.
  return `Past member (${id.slice(0, 4)})`;
}

/** Format service amounts with the currency's standard precision. */
export function moneyLabel(currency: string, amount: string): string {
  return formatCurrency(amount, currency);
}

/** Format an ISO expense timestamp as "Today, 1:30 pm" or a short date and time. */
function formatExpenseDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  const time = new Intl.DateTimeFormat('en', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(date)
    .toLowerCase();

  if (sameDay) return `Today, ${time}`;

  const day = new Intl.DateTimeFormat('en', {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date);

  return `${day}, ${time}`;
}

/** Summarize how an expense was divided for the detail header. */
function expenseSplitSummary(expense: Expense): string {
  if (expense.split?.mode === 'equal') {
    return `Split equally by ${expense.split.userIds.length}.`;
  }
  if (expense.split?.mode === 'percent') return 'Split by percent.';
  if (expense.split?.mode === 'fixed') return 'Split by amount.';
  return `Shared by ${expense.shares.length}.`;
}

/**
 * Money this member already recorded for one person and that person has not confirmed yet.
 * Balances change only on confirmation, so without this the same debt looks unpaid and gets recorded twice.
 */
export function waitingMinor(settlements: Settlement[], fromUserId: string, toUserId: string): string {
  return settlements
    .filter(payment =>
      payment.status === 'pending' &&
      payment.fromUserId === fromUserId &&
      payment.toUserId === toUserId)
    .reduce((sum, payment) => sum + BigInt(payment.amountMinor), 0n)
    .toString();
}

/** Confirmation prompt shared by suggested-payment settle and manual settlement entry. */
function ConfirmSettle({
  recipientName,
  amountLabel,
  waitingLabel,
  saving,
  controls,
  onConfirm,
  onCancel,
}: {
  recipientName: string;
  amountLabel: string;
  /** Set when an earlier payment to this person is not confirmed yet. */
  waitingLabel?: string;
  saving: boolean;
  controls: ExpenseControls;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { Button, Line } = controls;

  return <>
    <Line text={`Did you pay ${recipientName}?`} />
    <Line text={amountLabel} />
    {waitingLabel && <Line
      text={`You already recorded ${waitingLabel}. ${recipientName} hasn't confirmed it yet. Only continue if this is another payment.`}
    />}
    <Line text={`CircleUp doesn't move money. We'll ask ${recipientName} to confirm they got it.`} />
    {saving && <>
      <Line text="Marking it settled" />
      <Line text="This takes a moment." />
    </>}
    <Button label="Yes, mark settled" press={onConfirm} disabled={saving} />
    <Button label="Not yet" press={onCancel} disabled={saving} />
  </>;
}

/** One debt of this member: what waits for the other person, and a button for the part still to pay. */
export function OwnDebt({
  recipientName,
  owedMinor,
  waitingMinor,
  currency,
  saving,
  controls,
  onSettle,
}: {
  recipientName: string;
  owedMinor: string;
  waitingMinor: string;
  currency: string;
  saving: boolean;
  controls: ExpenseControls;
  onSettle: (amountMinor: string) => void;
}) {
  const { Button, Line } = controls;
  // Something can be left to pay while a payment waits, for example after a new expense.
  const rest = BigInt(owedMinor) - BigInt(waitingMinor);

  return <>
    {waitingMinor !== '0' && <Line
      text={`Waiting for ${recipientName} to confirm ${moneyLabel(currency, waitingMinor)}.`}
    />}
    {rest > 0n && <Button
      label={'Mark settled · ' + recipientName}
      press={() => onSettle(rest.toString())}
      disabled={saving}
    />}
  </>;
}

/** Build a prefilled edit draft using fixed share amounts so exact minor units survive round-tripping. */
export function draftFromExpense(
  expense: Expense,
  members: ExpenseMember[],
  currency: string,
): ExpenseDraft {
  const split = expense.split ?? { mode: 'fixed' as const, shares: expense.shares };
  const selected = new Set(
    split.mode === 'equal'
      ? split.userIds
      : split.shares.map(share => share.userId),
  );
  const valueByUser = new Map<string, string>();

  if (split.mode === 'fixed') {
    for (const share of split.shares) {
      valueByUser.set(share.userId, formatInputAmount(share.amountMinor, currency));
    }
  } else if (split.mode === 'percent') {
    for (const share of split.shares) {
      valueByUser.set(share.userId, String(share.basisPoints / 100));
    }
  }

  return {
    description: expense.description,
    payerId: expense.payerId,
    total: formatInputAmount(expense.totalMinor, currency),
    mode: split.mode,
    participants: Object.fromEntries(
      members.map(member => [
        member.userId,
        {
          selected: selected.has(member.userId),
          value: valueByUser.get(member.userId) ?? '',
        },
      ]),
    ),
  };
}

/** Form to add or edit an expense: description, total, payer and how to split it. */
function ExpenseForm({
  members,
  selfId,
  controls,
  saving,
  currency,
  title = 'Add expense',
  submitLabel = 'Save expense',
  initial,
  pastMemberIds = [],
  onSubmit,
  onCancel,
}: {
  members: ExpenseMember[];
  selfId: string;
  controls: ExpenseControls;
  saving: boolean;
  currency: string;
  title?: string;
  submitLabel?: string;
  initial?: ExpenseDraft;
  pastMemberIds?: string[];
  onSubmit: (input: ExpenseInput) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const { Button, Field, Line } = controls;
  const pastMembers = new Set(pastMemberIds);

  const [draft, setDraft] = useState<ExpenseDraft>(() => initial ?? {
    description: '',
    payerId: members.some(m => m.userId === selfId) ? selfId : members[0].userId,
    total: '',
    mode: 'equal',
    participants: Object.fromEntries(members.map(m => [m.userId, { selected: true, value: '' }])),
  });

  const [error, setError] = useState('');

  /** The label shown for a member id. */
  const name = (id: string) => expenseMemberName(members, selfId, id);

  /** Change one member's include flag or share value in the draft. */
  function participant(id: string, change: { selected?: boolean; value?: string }) {
    setDraft(old => ({
      ...old,
      participants: {
        ...old.participants,
        [id]: { ...(old.participants[id] ?? { selected: false, value: '' }), ...change },
      },
    }));
  }

  /** Validate the draft and save it; on success clear new-expense text fields. */
  async function submit() {
    const currentIds = new Set(members.map(m => m.userId));

    if (pastMembers.has(draft.payerId)) {
      setError('A past member cannot be the payer. Choose a current member.');
      return;
    }

    // Someone may have left the group while the form was open.
    const current = {
      ...draft,
      participants: Object.fromEntries(
        Object.entries(draft.participants).filter(([id]) => currentIds.has(id)),
      ),
    };

    const result = expenseInput(current, members, currency);

    if ('error' in result) {
      setError(result.error);
      return;
    }

    setError('');

    if (await onSubmit(result.input) && !initial) {
      setDraft(old => ({
        ...old,
        description: '',
        total: '',
        participants: Object.fromEntries(
          Object.entries(old.participants).map(([id, row]) => [id, { ...row, value: '' }]),
        ),
      }));
    }
  }

  const selectedCount = Object.values(draft.participants).filter(row => row.selected).length;
  const splitModeLabel = (mode: Split['mode']) =>
    mode === 'equal'
      ? (selectedCount > 0 ? `Equally by ${selectedCount}` : 'Equally')
      : mode === 'fixed'
        ? 'By amount'
        : 'By percent';

  return <>
    <Line text={title} />
    {saving && initial && <Line text="Saving changes" />}
    <Field
      label="Description"
      value={draft.description}
      change={description => setDraft({ ...draft, description })}
    />
    <Field
      label={'Total (' + currency + ')'}
      value={draft.total}
      change={total => setDraft({ ...draft, total })}
      numeric
    />
    <Line text={'Payer: ' + name(draft.payerId)} />
    {members.filter(member => !pastMembers.has(member.userId)).map(member => <Button
      key={member.userId}
      label={'Set payer · ' + name(member.userId)}
      press={() => setDraft({ ...draft, payerId: member.userId })}
      disabled={saving || draft.payerId === member.userId}
    />)}
    <Line text={'Split: ' + splitModeLabel(draft.mode)} />
    {(['equal', 'fixed', 'percent'] as Split['mode'][]).map(mode => <Button
      key={mode}
      label={splitModeLabel(mode)}
      press={() => setDraft({ ...draft, mode })}
      disabled={saving || draft.mode === mode}
    />)}
    {members.map(member => {
      const row = draft.participants[member.userId] ?? { selected: false, value: '' };

      return <React.Fragment key={member.userId}>
        <Button
          label={(row.selected ? 'Remove · ' : 'Include · ') +
            (pastMembers.has(member.userId) ? 'Past member · ' : '') + name(member.userId)}
          press={() => participant(member.userId, { selected: !row.selected })}
          disabled={saving}
        />
        {row.selected && draft.mode !== 'equal' && <Field
          label={name(member.userId) + (draft.mode === 'fixed' ? ' (' + currency + ')' : ' (%)')}
          value={row.value}
          change={value => participant(member.userId, { value })}
          numeric
        />}
      </React.Fragment>;
    })}
    {initial && <Line text="Everyone in the split will see what changed." />}
    {error && <Line text={error} />}
    <Button
      label={submitLabel}
      press={() => {
        void submit();
      }}
      disabled={saving}
    />
    {onCancel && <Button label="Cancel" press={onCancel} disabled={saving} />}
  </>;
}

/** Form to record a payment you made to another member. */
function SettlementForm({
  members,
  pastRecipients,
  settlements,
  selfId,
  controller,
  controls,
  saving,
  currency,
}: {
  members: ExpenseMember[];
  pastRecipients: string[];
  settlements: Settlement[];
  selfId: string;
  controller: ExpenseController;
  controls: ExpenseControls;
  saving: boolean;
  currency: string;
}) {
  const { Button, Field, Line } = controls;
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState<{ toUserId: string; amountMinor: string }>();
  const recipients = [
    ...members.filter(member => member.userId !== selfId).map(member => member.userId),
    ...pastRecipients.filter(id => id !== selfId && !members.some(member => member.userId === id)),
  ];

  /** Validate the recipient and amount, then open the confirmation step. */
  function requestConfirm() {
    const amountMinor = currencyMinor(amount, currency);

    if (!amountMinor || recipient === selfId || !recipients.includes(recipient)) {
      setError('Choose a recipient and enter a positive amount in the group currency.');
      return;
    }

    setError('');
    setConfirming({ toUserId: recipient, amountMinor });
  }

  /** Record the confirmed payment as pending and reset the form on success. */
  async function submitConfirmed() {
    if (!confirming) return;

    if (await controller.settle(confirming)) {
      setConfirming(undefined);
      setAmount('');
      setRecipient('');
    }
  }

  if (confirming) {
    const waiting = waitingMinor(settlements, selfId, confirming.toUserId);

    return <ConfirmSettle
      recipientName={expenseMemberName(members, selfId, confirming.toUserId)}
      amountLabel={moneyLabel(currency, confirming.amountMinor)}
      waitingLabel={waiting === '0' ? undefined : moneyLabel(currency, waiting)}
      saving={saving}
      controls={controls}
      onConfirm={() => {
        void submitConfirmed();
      }}
      onCancel={() => setConfirming(undefined)}
    />;
  }

  return <>
    <Line text="Record a payment you made" />
    <Line
      text={
        'Recipient: ' + (recipient ? expenseMemberName(members, selfId, recipient) : 'Choose a member')
      }
    />
    {recipients.map(id => <Button
      key={id}
      label={'Pay · ' + expenseMemberName(members, selfId, id)}
      press={() => setRecipient(id)}
      disabled={saving || recipient === id}
    />)}
    <Field label={'Payment (' + currency + ')'} value={amount} change={setAmount} numeric />
    {error && <Line text={error} />}
    <Button
      label="Record payment"
      press={requestConfirm}
      disabled={saving}
    />
    <Line text="CircleUp doesn't move money. The recipient must confirm the payment before balances change." />
  </>;
}

/** Let a linked parent approve a suggested student-to-creditor payment. */
function StudentParentPayments({groupId,origin,session,selfId,members,payments,settlements,currency,refreshExpenses,controls,Panel}:{
  groupId:string;origin:string;session:MemberSessionAccess;selfId:string;members:ExpenseMember[];
  payments:{fromUserId:string;toUserId:string;amountMinor:string}[];
  settlements:{id:string;status:'pending'|'confirmed'|'cancelled'|'rejected'}[];
  currency:string;refreshExpenses:()=>void;controls:ExpenseControls;
  Panel: DetailPanelComponent;
}) {
  const {Button,Field,Line}=controls;
  const api=useMemo(()=>createParentPaymentApi({origin,session}),[origin,session]);
  const [parents,setParents]=useState<LinkedParent[]>([]); const [items,setItems]=useState<ParentPayment[]>();
  const [contextLoaded,setContextLoaded]=useState(false); const [contextError,setContextError]=useState(false);
  const [submitError,setSubmitError]=useState(false); const [linkHint,setLinkHint]=useState(false);
  const [recipient,setRecipient]=useState(''); const [parentId,setParentId]=useState(''); const [amount,setAmount]=useState('');
  const [message,setMessage]=useState(''); const [busy,setBusy]=useState(false); const [version,setVersion]=useState(0);
  const [open,setOpen]=useState(false);
  const retryKey=useRef(''); const [knownCurrency,setKnownCurrency]=useState(currency);
  const [cursor,setCursor]=useState<string>(); const [nextCursor,setNextCursor]=useState<string>();
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{ const abort=new AbortController(); let current=true;
    setContextError(false);
    Promise.all([api.context(groupId,abort.signal),api.own(groupId,abort.signal,cursor)]).then(([context,history])=>{
      if(current){setParents(context.parents);setContextLoaded(true);setItems(old=>cursor?[...(old??[]),...history.items]:history.items);setKnownCurrency(context.currency);setNextCursor(history.nextCursor);}
    },()=>{if(current){setContextError(true);setMessage("We couldn't load payment requests. Check your connection. Nothing you did is lost.");}});
    return()=>{current=false;abort.abort();};
  },[api,groupId,version,cursor]);
  const eligible=payments.filter(payment=>payment.fromUserId===selfId);
  /** Reload parent context and request history. */
  function reload(){setItems(undefined);setCursor(undefined);setContextLoaded(false);setContextError(false);setMessage('');setVersion(value=>value+1);refreshExpenses();}
  async function submit(){
    if(!recipient||!parentId){setMessage('Choose a suggested payment and a linked parent.');return;}
    const selected=eligible.find(payment=>payment.toUserId===recipient); const amountMinor=currencyMinor(amount,knownCurrency);
    if(!selected||!amountMinor||BigInt(amountMinor)>BigInt(selected.amountMinor)){setMessage('Enter an amount within the suggested payment.');return;}
    setBusy(true);setMessage('');setSubmitError(false);
    try{retryKey.current||=parentPaymentKey();await api.create(groupId,{parentId,toUserId:recipient,amountMinor},retryKey.current);if(!mounted.current)return;retryKey.current='';setMessage('Parent payment request sent.');setParentId('');setAmount('');setVersion(value=>value+1);}
    catch{if(mounted.current){setSubmitError(true);setMessage("We couldn't send the request. Check your connection. Nothing you did is lost.");}}
    finally{if(mounted.current)setBusy(false);}
  }
  return <>
    <Button label={parents.length > 0 && eligible.length > 0 ? 'Ask a parent to pay' : 'Parent payment requests'}
      press={()=>setOpen(true)} disabled={busy} />
    <Panel title="Parent payment requests" open={open} onClose={()=>{if(!busy)setOpen(false);}}>
    <Line text="Parent payment requests" />
    <Button label="Refresh parent payment requests" press={reload} disabled={busy} />
    {items?.map(item=>{
      const settlement=item.settlementId?settlements.find(payment=>payment.id===item.settlementId):undefined;
      const status=item.status==='approved'&&settlement?.status==='pending'?'approved · pending creditor confirmation':item.status==='approved'&&settlement?.status==='confirmed'?'approved · confirmed':item.status;
      return <Line key={item.id} text={`${expenseMemberName(members,selfId,item.toUserId)} · ${moneyLabel(item.currency,item.amountMinor)} · ${status}`} />;
    })}
    {items?.length===0&&<Line text="No parent payment requests yet." />}
    {nextCursor&&<Button label="Load more parent requests" press={()=>setCursor(nextCursor)} disabled={busy} />}
    {!items&&!contextError&&<Line text="Loading parent payment requests…" />}
    {busy&&<Line text="Asking your parent" />}
    {message&&<Line text={message} />}
    {contextError&&<Button label="Try again" press={reload} disabled={busy} />}
    {contextLoaded&&parents.length===0&&<>
      <Line text="Ask a parent to pay" />
      <Line text="No parent linked" />
      <Line text="Link a parent first, then you can ask them to pay." />
      <Button label="Link a parent" press={()=>setLinkHint(true)} disabled={busy} />
      {linkHint&&<Line text="Link a parent in Family, then refresh parent payment requests." />}
    </>}
    {parents.length>0&&eligible.length>0&&<>
      <Line text="Ask a parent to pay" />
      {eligible.map(payment=><Button key={payment.toUserId} label={'Request payment to '+expenseMemberName(members,selfId,payment.toUserId)} press={()=>{retryKey.current='';setSubmitError(false);setRecipient(payment.toUserId);setAmount(formatInputAmount(payment.amountMinor,knownCurrency));}} disabled={busy} />)}
      <Line text={'Recipient: '+(recipient?expenseMemberName(members,selfId,recipient):'Choose a suggested payment')} />
      {parents.map(parent=><Button key={parent.id} label={'Choose parent · '+parent.displayName} press={()=>{retryKey.current='';setSubmitError(false);setParentId(parent.id);}} disabled={busy||parentId===parent.id} />)}
      <Field label={'Parent payment amount ('+knownCurrency+')'} value={amount} change={value=>{retryKey.current='';setSubmitError(false);setAmount(value);}} numeric />
      {submitError&&<Button label="Try again" press={()=>void submit()} disabled={busy} />}
      <Button label="Send parent payment request" press={()=>void submit()} disabled={busy||!recipient||!parentId} />
    </>}
    <Button label="Close parent payment requests" press={()=>setOpen(false)} disabled={busy} />
    </Panel>
  </>;
}

/** Expenses for one signed-in group. The inner key clears drafts when the account or group changes. */
export function GroupExpenses(props: GroupExpensesProps) {
  const identity = props.session.identity;
  if (!identity) return null;
  return <ExpensePanel key={props.groupId + '/' + identity.userId + '/' + identity.sessionId} {...props} />;
}

/** Balances, suggested payments, history and both forms for the open group. */
function ExpensePanel(props: GroupExpensesProps) {
  const { groupId, origin, session, members, Button, Line } = props;
  const Heading = props.Heading ?? Line;
  const Confirmation = props.Confirmation ?? InlineDetailPanel;
  const PaymentPanel = props.PaymentPanel ?? InlineDetailPanel;
  const selfId = session.identity?.userId ?? '';
  const [discoveryVersion, setDiscoveryVersion] = useState(0);

  const controller = useMemo(
    () => new ExpenseController(createExpenseApi({ origin, groupId, session })),
    [origin, groupId, session, selfId],
  );

  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const [selectedId, setSelectedId] = useState<string>();
  const [editingId, setEditingId] = useState<string>();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  const [confirmSettle, setConfirmSettle] = useState<{ toUserId: string; amountMinor: string }>();
  const [settlementAttempted, setSettlementAttempted] = useState(false);
  const [reviewPaymentId, setReviewPaymentId] = useState<string>();
  const [reviewAttempted, setReviewAttempted] = useState(false);

  useEffect(() => {
    void controller.start();
    return () => controller.dispose();
  }, [controller]);

  const lastVersion = useRef(props.version);

  // The circle changed: reload quietly, without clearing messages, loaded pages or open forms.
  useEffect(() => {
    if (lastVersion.current !== props.version) void controller.sync();
    lastVersion.current = props.version;
  }, [controller, props.version]);

  /** The label shown for a member id. */
  const name = (id: string) => expenseMemberName(members, selfId, id);
  const currency = state.balances?.currency;
  const isOwner = members.some(member => member.userId === selfId && member.role === 'owner');

  /** Return from the expense detail, edit or delete view to the list. */
  function closeDetail() {
    setSelectedId(undefined);
    setEditingId(undefined);
    setConfirmDeleteId(undefined);
  }

  /** Retry the failed request reported by the controller. */
  function retryLast() {
    void controller.retry();
    if (state.errorKind === 'load') setDiscoveryVersion(value => value + 1);
  }

  const loadingText =
    state.activeAction === 'load'
      ? (selectedId ? 'Loading the expense' : 'Loading expenses…')
      : state.activeAction === 'edit'
        ? 'Saving changes'
        : state.activeAction === 'delete'
          ? 'Deleting the expense'
          : state.activeAction === 'settle'
            ? 'Marking it settled'
            : state.activeAction === 'confirm'
              ? 'Saving your answer'
              : state.activeAction === 'remind'
                ? 'Sending your reminder'
                : undefined;

  const status = <>
    <Line text="Expenses and balances" />
    <Button
      label="Refresh expenses"
      press={() => {
        void controller.refresh();
        setDiscoveryVersion(value => value + 1);
      }}
      disabled={state.loading || state.saving}
    />
    {loadingText && <Line text={loadingText} />}
    {state.errorKind === 'removed' ? <>
      <Line text="You are no longer a member" />
      <Line text="You left this circle or the owner removed you." />
    </> : state.errorKind === 'load' ? <>
      <Line text={selectedId ? "We couldn't load the expense" : "We couldn't load expenses"} />
      <Line text="Check your connection. Nothing you did is lost." />
    </> : state.notice ? (
      <Line text={state.notice} />
    ) : null}
    {state.retryable && <Button
      label="Try again"
      press={retryLast}
      disabled={state.loading || state.saving}
    />}
  </>;

  const ready = currency && state.balances;
  const debtors = ready
    ? state.balances!.suggestedPayments.filter(payment => payment.toUserId === selfId)
    : [];
  const pendingToConfirm = ready
    ? state.settlements.filter(payment => payment.status === 'pending' && payment.toUserId === selfId)
    : [];
  const reviewPayment = pendingToConfirm.find(payment => payment.id === reviewPaymentId);
  const confirmedReceipts = ready
    ? state.settlements.filter(payment => payment.status === 'confirmed' && payment.toUserId === selfId)
    : [];

  /** Close only after the server has finished saving the answer. */
  function answerPayment(id: string, accept: boolean) {
    setReviewAttempted(true);
    void (accept ? controller.confirm(id) : controller.reject(id)).then(ok => {
      if (ok) setReviewPaymentId(undefined);
    });
  }

  const settle = ready && <>
      <Line text="Suggested payments" />
      {state.balances!.suggestedPayments.length === 0 && <>
        <Line text="Nothing to settle" />
        <Line text="You're all square." />
      </>}
      {confirmSettle && <Confirmation title="Confirm settlement" open onClose={() => { if (!state.saving) setConfirmSettle(undefined); }}>
        {(
        state.balances!.suggestedPayments.some(
          payment =>
            payment.fromUserId === selfId &&
            payment.toUserId === confirmSettle.toUserId,
        ) ? <ConfirmSettle
          recipientName={name(confirmSettle.toUserId)}
          amountLabel={moneyLabel(currency, confirmSettle.amountMinor)}
          saving={state.saving}
          controls={props}
          onConfirm={() => {
            setSettlementAttempted(true);
            void controller.settle(confirmSettle).then(ok => {
              if (ok) setConfirmSettle(undefined);
            });
          }}
          onCancel={() => setConfirmSettle(undefined)}
        /> : <>
          <Line text="Nothing to settle" />
          <Line text={`You're all square with ${name(confirmSettle.toUserId)}.`} />
          <Button label="Not yet" press={() => setConfirmSettle(undefined)} disabled={false} />
        </>
        )}
        {settlementAttempted && !state.saving && state.notice && <Line text={state.notice} />}
      </Confirmation>}
      {state.balances!.suggestedPayments.map(payment => <React.Fragment
        key={payment.fromUserId + '/' + payment.toUserId}
      >
        <Line text={
          name(payment.fromUserId) + ' → ' + name(payment.toUserId) +
          ' · ' + moneyLabel(currency, payment.amountMinor)
        } />
        {payment.fromUserId === selfId && <OwnDebt
          recipientName={name(payment.toUserId)}
          owedMinor={payment.amountMinor}
          waitingMinor={waitingMinor(state.settlements, selfId, payment.toUserId)}
          currency={currency}
          saving={state.saving}
          controls={props}
          onSettle={amountMinor => { setSettlementAttempted(false); setConfirmSettle({ toUserId: payment.toUserId, amountMinor }); }}
        />}
        {payment.toUserId === selfId &&
          members.some(member => member.userId === payment.fromUserId) && <Button
            label={'Remind ' + name(payment.fromUserId)}
            press={() => { void controller.remind(payment.fromUserId); }}
            disabled={state.saving}
          />}
        {payment.toUserId === selfId &&
          !members.some(member => member.userId === payment.fromUserId) && <Button
            label={'Record received from ' + name(payment.fromUserId)}
            press={() => {
              void controller.receive({
                fromUserId: payment.fromUserId,
                amountMinor: payment.amountMinor,
              });
            }}
            disabled={state.saving}
          />}
      </React.Fragment>)}
      {debtors.length === 0 && <>
        <Line text="Nobody owes you" />
        <Line text="There's no one to remind right now." />
      </>}
      <StudentParentPayments groupId={groupId} origin={origin} session={session} selfId={selfId} members={members} payments={state.balances!.suggestedPayments} settlements={state.settlements} currency={currency} refreshExpenses={()=>void controller.refresh()} controls={props} Panel={PaymentPanel} />
  </>;

  const history = ready && <>
      <Line text="Confirm received" />
      {pendingToConfirm.length === 0 ? <>
        <Line text="Nothing to confirm" />
        <Line text="When someone says they paid you, you'll see it here." />
      </> : pendingToConfirm.map(payment => <React.Fragment key={'confirm/' + payment.id}>
        <Line text={`${name(payment.fromUserId)} says they paid you`} />
        <Line text={moneyLabel(currency, payment.amountMinor)} />
        <Button label="Review payment" press={() => { setReviewAttempted(false); setReviewPaymentId(payment.id); }} disabled={state.saving} />
      </React.Fragment>)}
      {reviewPaymentId && <PaymentPanel title="Review payment" open onClose={() => { if (!state.saving) setReviewPaymentId(undefined); }}>
        {reviewPayment ? <>
        <Line text={`${name(reviewPayment.fromUserId)} says they paid you`} />
        <Line text={moneyLabel(currency, reviewPayment.amountMinor)} />
        <Line text="Check your bank or wallet first." />
        <Button
          label="Yes, I got it"
          press={() => answerPayment(reviewPayment.id, true)}
          disabled={state.saving}
        />
        <Button
          label="I didn't get it"
          press={() => answerPayment(reviewPayment.id, false)}
          disabled={state.saving}
        />
        </> : <Line text="This payment is no longer waiting for confirmation." />}
        <Line text="Earlier confirmed payments" />
        {confirmedReceipts.length === 0 && <Line text="No earlier confirmed payments on this page." />}
        {confirmedReceipts.map(payment => <Line key={payment.id}
          text={`${name(payment.fromUserId)} · ${moneyLabel(currency, payment.amountMinor)}`} />)}
        {state.settlementCursor && <Button label="Load earlier payments"
          press={() => { setReviewAttempted(true); void controller.moreSettlements(); }}
          disabled={state.saving || state.loading || state.loadingSettlements} />}
        {reviewAttempted && !state.saving && state.notice && <Line text={state.notice} />}
        <Button label="Close payment review" press={() => setReviewPaymentId(undefined)} disabled={state.saving} />
      </PaymentPanel>}
      <Line text="Payment history" />
      {state.settlements.length === 0 && <Line text="No payments recorded yet." />}
      {state.settlements.map(payment => <React.Fragment key={payment.id}>
        <Line
          text={
            name(payment.fromUserId) +
            ' → ' +
            name(payment.toUserId) +
            ' · ' +
            moneyLabel(currency, payment.amountMinor) +
            ' · ' +
            payment.status
          }
        />
        {payment.status === 'pending' && payment.fromUserId === selfId && <Button
          label="Cancel payment"
          press={() => {
            void controller.cancel(payment.id);
          }}
          disabled={state.saving}
        />}
      </React.Fragment>)}
      {state.settlementCursor && <Button
        label="Load more payments"
        press={() => {
          void controller.moreSettlements();
        }}
        disabled={state.loading || state.loadingSettlements}
      />}
  </>;

  const selectedItem = ready && selectedId
    ? state.items.find(item => item.id === selectedId)
    : undefined;

  const detail = ready && selectedId ? (() => {
    if (!selectedItem) {
      if (editingId === selectedId) {
        return <>
          <Line text="Nothing to edit" />
          <Line text="This expense was deleted." />
          <Button label="Back to money" press={closeDetail} disabled={state.saving} />
        </>;
      }
      if (confirmDeleteId === selectedId) {
        return <>
          <Line text="This expense is already gone" />
          <Line text="Someone deleted it before you did." />
          <Button label="Back to money" press={closeDetail} disabled={state.saving} />
        </>;
      }
      return <>
        <Line text="This expense was deleted" />
        <Line text="Balances are already updated." />
        <Button label="Back to money" press={closeDetail} disabled={state.saving} />
      </>;
    }

    const deleted = Boolean(selectedItem.deletedAt);
    const locked = Boolean(selectedItem.locked);
    const canManage = !deleted && !locked && (selectedItem.actorId === selfId || isOwner);
    const pastMemberIds = [
      ...new Set([selectedItem.payerId, ...selectedItem.shares.map(share => share.userId)]),
    ].filter(id => !members.some(member => member.userId === id));
    const editMembers = [
      ...members,
      ...pastMemberIds.map(userId => ({ userId, role: 'past' })),
    ];

    if (editingId === selectedItem.id) {
      if (deleted || !canManage || editMembers.length === 0) {
        return <>
          <Line text="Nothing to edit" />
          <Line text="This expense was deleted." />
          <Button label="Back to money" press={closeDetail} disabled={state.saving} />
        </>;
      }

      return <ExpenseForm
        key={'edit/' + selectedItem.id}
        title="Edit expense"
        submitLabel="Save changes"
        initial={draftFromExpense(selectedItem, editMembers, selectedItem.currency)}
        members={editMembers}
        pastMemberIds={pastMemberIds}
        selfId={selfId}
        controls={props}
        saving={state.saving}
        currency={selectedItem.currency}
        onSubmit={async input => {
          const saved = await controller.edit(selectedItem.id, input);
          if (saved) setEditingId(undefined);
          return saved;
        }}
        onCancel={() => setEditingId(undefined)}
      />;
    }

    if (confirmDeleteId === selectedItem.id) {
      if (deleted) {
        return <>
          <Line text="This expense is already gone" />
          <Line text="Someone deleted it before you did." />
          <Button label="Back to money" press={closeDetail} disabled={state.saving} />
        </>;
      }

      return <>
        <Line text={`Delete ${selectedItem.description}?`} />
        <Line text={`${moneyLabel(selectedItem.currency, selectedItem.totalMinor)} comes off the total and everyone's balance changes. You can't undo this.`} />
        {state.saving && <>
          <Line text="Deleting the expense" />
          <Line text="This takes a moment." />
        </>}
        <Button
          label="Delete"
          press={() => {
            void controller.remove(selectedItem.id).then(ok => {
              if (ok) setConfirmDeleteId(undefined);
            });
          }}
          disabled={state.saving}
        />
        <Button
          label="Keep it"
          press={() => setConfirmDeleteId(undefined)}
          disabled={state.saving}
        />
      </>;
    }

    return <>
      <Button label="Back to money" press={closeDetail} disabled={state.saving} />
      <Heading text={selectedItem.description} />
      <Line text={`${name(selectedItem.payerId)} paid`} />
      <Heading amount text={moneyLabel(selectedItem.currency, selectedItem.totalMinor)} />
      <Line text={`${formatExpenseDate(selectedItem.createdAt)} ${expenseSplitSummary(selectedItem)}`} />
      {selectedItem.shares.map(share => <Line
        key={share.userId}
        text={name(share.userId) + ' · ' + moneyLabel(selectedItem.currency, share.amountMinor)}
      />)}
      {deleted && <>
        <Line text="This expense was deleted" />
        <Line text="Balances are already updated." />
      </>}
      {locked && !deleted && <Line text="Locked (settlement exists)" />}
      {canManage && <>
        <Button
          label="Edit"
          press={() => {
            setConfirmDeleteId(undefined);
            setEditingId(selectedItem.id);
          }}
          disabled={state.saving}
        />
        <Button
          label="Delete"
          press={() => {
            setEditingId(undefined);
            setConfirmDeleteId(selectedItem.id);
          }}
          disabled={state.saving}
        />
      </>}
    </>;
  })() : undefined;

  const expenses = ready && <>
      <Line text="Recent expenses" />
      {state.items.length === 0 && <Line text="No expenses yet." />}
      {state.items.map(item => {
        const deleted = Boolean(item.deletedAt);
        const locked = Boolean(item.locked);
        const statusLabel = deleted
          ? ' · Deleted (kept in history)'
          : locked
            ? ' · Locked (settlement exists)'
            : '';

        return <React.Fragment key={item.id}>
          <Line
            text={
              item.description +
              ' · ' +
              moneyLabel(item.currency, item.totalMinor) +
              ' · Paid by ' +
              name(item.payerId) +
              statusLabel
            }
          />
          <Button
            label={'View · ' + item.description}
            press={() => {
              setEditingId(undefined);
              setConfirmDeleteId(undefined);
              setSelectedId(item.id);
            }}
            disabled={state.saving}
          />
        </React.Fragment>;
      })}
      {state.nextCursor && <Button
        label="Load more expenses"
        press={() => {
          void controller.more();
        }}
        disabled={state.loading || state.loadingMore}
      />}
  </>;

  const add = ready && <>
      {members.length > 0 && <>
        <TeacherSplit
          {...props}
          discover
          discoverVersion={discoveryVersion}
          onSaved={() => void controller.refresh()}
        />
        <ExpenseForm
          members={members}
          selfId={selfId}
          controls={props}
          saving={state.saving}
          currency={currency}
          onSubmit={input => controller.create(input)}
        />
        <SettlementForm
          members={members}
          settlements={state.settlements}
          pastRecipients={state.balances!.suggestedPayments
            .filter(payment => payment.fromUserId === selfId)
            .map(payment => payment.toUserId)}
          selfId={selfId}
          controller={controller}
          controls={props}
          saving={state.saving}
          currency={currency}
        />
      </>}
  </>;

  if (props.Layout) {
    return <props.Layout
      status={status}
      currency={currency}
      selfId={selfId}
      name={name}
      balances={state.balances?.balances ?? []}
      payments={state.balances?.suggestedPayments ?? []}
      settle={settle}
      history={history}
      expenses={expenses}
      add={add}
      detail={detail}
      detailTitle={editingId ? 'Edit expense' : confirmDeleteId ? 'Delete expense' : 'Expense details'}
      closeDetail={() => { if (!state.saving) closeDetail(); }}
      detailBusy={state.saving}
    />;
  }

  return <>
    {status}
    {ready && (detail ?? <>
      <Line text={'Currency: ' + currency} />
      <Line text="Net balances" />
      {state.balances!.balances.length === 0 && <Line text="No balances yet." />}
      {state.balances!.balances.map(row => {
        const negative = row.netMinor.startsWith('-');
        const zero = row.netMinor === '0';
        const amount = negative ? row.netMinor.slice(1) : row.netMinor;
        const status = zero ? 'settled' : negative ? 'owes ' : 'is owed ';

        return <Line
          key={row.userId}
          text={name(row.userId) + ' · ' + status + (zero ? '' : moneyLabel(currency, amount))}
        />;
      })}
      {settle}
      {history}
      {expenses}
      {add}
    </>)}
  </>;
}
