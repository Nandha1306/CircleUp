import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { memberName } from '../member-ui/names';
import { createExpenseApi } from './api';
import { ExpenseController } from './controller';
import { currencyMinor, expenseInput, formatCurrency, formatInputAmount, type ExpenseDraft } from './form';
import type { Expense, ExpenseInput, ExpenseMember, Split } from './model';
import { TeacherSplit } from './TeacherSplit';
import { createParentPaymentApi, parentPaymentKey, type LinkedParent, type ParentPayment } from './parent-payments-api';

/** The visual controls each platform passes in. */
export type ExpenseControls = {
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Field: ComponentType<{ label: string; value: string; change: (value: string) => void }>;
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

  return <>
    <Line text={title} />
    <Field
      label="Description"
      value={draft.description}
      change={description => setDraft({ ...draft, description })}
    />
    <Field
      label={'Total (' + currency + ')'}
      value={draft.total}
      change={total => setDraft({ ...draft, total })}
    />
    <Line text={'Payer: ' + name(draft.payerId)} />
    {members.filter(member => !pastMembers.has(member.userId)).map(member => <Button
      key={member.userId}
      label={'Set payer · ' + name(member.userId)}
      press={() => setDraft({ ...draft, payerId: member.userId })}
      disabled={saving || draft.payerId === member.userId}
    />)}
    <Line text={'Split: ' + draft.mode} />
    {(['equal', 'fixed', 'percent'] as Split['mode'][]).map(mode => <Button
      key={mode}
      label={mode}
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
        />}
      </React.Fragment>;
    })}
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
  selfId,
  controller,
  controls,
  saving,
  currency,
}: {
  members: ExpenseMember[];
  pastRecipients: string[];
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
  const recipients = [
    ...members.filter(member => member.userId !== selfId).map(member => member.userId),
    ...pastRecipients.filter(id => id !== selfId && !members.some(member => member.userId === id)),
  ];

  /** Check the recipient and amount, then record the payment as pending. */
  async function submit() {
    const amountMinor = currencyMinor(amount, currency);

    if (!amountMinor || recipient === selfId || !recipients.includes(recipient)) {
      setError('Choose a recipient and enter a positive amount in the group currency.');
      return;
    }

    setError('');

    if (await controller.settle({ toUserId: recipient, amountMinor })) {
      setAmount('');
      setRecipient('');
    }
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
    <Field label={'Payment (' + currency + ')'} value={amount} change={setAmount} />
    {error && <Line text={error} />}
    <Button
      label="Record payment"
      press={() => {
        void submit();
      }}
      disabled={saving}
    />
    <Line text="The recipient must confirm the payment before balances change." />
  </>;
}

/** Let a linked parent approve a suggested student-to-creditor payment. */
function StudentParentPayments({groupId,origin,session,selfId,members,payments,settlements,currency,refreshExpenses,controls}:{
  groupId:string;origin:string;session:MemberSessionAccess;selfId:string;members:ExpenseMember[];
  payments:{fromUserId:string;toUserId:string;amountMinor:string}[];
  settlements:{id:string;status:'pending'|'confirmed'|'cancelled'|'rejected'}[];
  currency:string;refreshExpenses:()=>void;controls:ExpenseControls;
}) {
  const {Button,Field,Line}=controls;
  const api=useMemo(()=>createParentPaymentApi({origin,session}),[origin,session]);
  const [parents,setParents]=useState<LinkedParent[]>([]); const [items,setItems]=useState<ParentPayment[]>();
  const [recipient,setRecipient]=useState(''); const [parentId,setParentId]=useState(''); const [amount,setAmount]=useState('');
  const [message,setMessage]=useState(''); const [busy,setBusy]=useState(false); const [version,setVersion]=useState(0);
  const retryKey=useRef(''); const [knownCurrency,setKnownCurrency]=useState(currency);
  const [cursor,setCursor]=useState<string>(); const [nextCursor,setNextCursor]=useState<string>();
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{ const abort=new AbortController(); let current=true;
    Promise.all([api.context(groupId,abort.signal),api.own(groupId,abort.signal,cursor)]).then(([context,history])=>{
      if(current){setParents(context.parents);setItems(old=>cursor?[...(old??[]),...history.items]:history.items);setKnownCurrency(context.currency);setNextCursor(history.nextCursor);}
    },error=>{if(current)setMessage(error instanceof Error?error.message:'Payment requests could not be loaded.');});
    return()=>{current=false;abort.abort();};
  },[api,groupId,version,cursor]);
  const eligible=payments.filter(payment=>payment.fromUserId===selfId);
  async function submit(){
    if(!recipient||!parentId){setMessage('Choose a suggested payment and a linked parent.');return;}
    const selected=eligible.find(payment=>payment.toUserId===recipient); const amountMinor=currencyMinor(amount,knownCurrency);
    if(!selected||!amountMinor||BigInt(amountMinor)>BigInt(selected.amountMinor)){setMessage('Enter an amount within the suggested payment.');return;}
    setBusy(true);setMessage('');
    try{retryKey.current||=parentPaymentKey();await api.create(groupId,{parentId,toUserId:recipient,amountMinor},retryKey.current);if(!mounted.current)return;retryKey.current='';setMessage('Parent payment request sent.');setParentId('');setAmount('');setVersion(value=>value+1);}
    catch(error){if(mounted.current)setMessage(error instanceof Error?error.message:'Payment request could not be sent.');}
    finally{if(mounted.current)setBusy(false);}
  }
  return <>
    <Line text="Parent payment requests" />
    <Button label="Refresh parent payment requests" press={()=>{setItems(undefined);setCursor(undefined);setVersion(value=>value+1);refreshExpenses();}} disabled={busy} />
    {items?.map(item=>{
      const settlement=item.settlementId?settlements.find(payment=>payment.id===item.settlementId):undefined;
      const status=item.status==='approved'&&settlement?.status==='pending'?'approved · pending creditor confirmation':item.status==='approved'&&settlement?.status==='confirmed'?'approved · confirmed':item.status;
      return <Line key={item.id} text={`${expenseMemberName(members,selfId,item.toUserId)} · ${moneyLabel(item.currency,item.amountMinor)} · ${status}`} />;
    })}
    {items?.length===0&&<Line text="No parent payment requests yet." />}
    {nextCursor&&<Button label="Load more parent requests" press={()=>setCursor(nextCursor)} disabled={busy} />}
    {!items&&<Line text="Loading parent payment requests…" />}
    {message&&<Line text={message} />}
    {parents.length>0&&eligible.length>0&&<>
      <Line text="Ask a parent to pay" />
      {eligible.map(payment=><Button key={payment.toUserId} label={'Request payment to '+expenseMemberName(members,selfId,payment.toUserId)} press={()=>{retryKey.current='';setRecipient(payment.toUserId);setAmount(formatInputAmount(payment.amountMinor,knownCurrency));}} disabled={busy} />)}
      <Line text={'Recipient: '+(recipient?expenseMemberName(members,selfId,recipient):'Choose a suggested payment')} />
      {parents.map(parent=><Button key={parent.id} label={'Choose parent · '+parent.displayName} press={()=>{retryKey.current='';setParentId(parent.id);}} disabled={busy||parentId===parent.id} />)}
      <Field label={'Parent payment amount ('+knownCurrency+')'} value={amount} change={value=>{retryKey.current='';setAmount(value);}} />
      <Button label="Send parent payment request" press={()=>void submit()} disabled={busy||!recipient||!parentId} />
    </>}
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
  const selfId = session.identity?.userId ?? '';
  const [discoveryVersion, setDiscoveryVersion] = useState(0);

  const controller = useMemo(
    () => new ExpenseController(createExpenseApi({ origin, groupId, session })),
    [origin, groupId, session, selfId],
  );

  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const [editingId, setEditingId] = useState<string>();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();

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
    {state.loading && <Line text="Loading expenses…" />}
    {state.notice && <Line text={state.notice} />}
  </>;

  const ready = currency && state.balances;

  const settle = ready && <>
      <Line text="Suggested payments" />
      {state.balances!.suggestedPayments.length === 0 && <Line text="No payments suggested." />}
      {state.balances!.suggestedPayments.map(payment => <React.Fragment
        key={payment.fromUserId + '/' + payment.toUserId}
      >
        <Line text={
          name(payment.fromUserId) + ' → ' + name(payment.toUserId) +
          ' · ' + moneyLabel(currency, payment.amountMinor)
        } />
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
      <StudentParentPayments groupId={groupId} origin={origin} session={session} selfId={selfId} members={members} payments={state.balances!.suggestedPayments} settlements={state.settlements} currency={currency} refreshExpenses={()=>void controller.refresh()} controls={props} />
  </>;

  const history = ready && <>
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
        {payment.status === 'pending' && payment.toUserId === selfId && <Button
          label="Confirm receipt"
          press={() => {
            void controller.confirm(payment.id);
          }}
          disabled={state.saving}
        />}
        {payment.status === 'pending' && payment.toUserId === selfId && <Button
          label="Reject payment"
          press={() => {
            void controller.reject(payment.id);
          }}
          disabled={state.saving}
        />}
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

  const expenses = ready && <>
      <Line text="Recent expenses" />
      {state.items.length === 0 && <Line text="No expenses yet." />}
      {state.items.map(item => {
        const deleted = Boolean(item.deletedAt);
        const locked = Boolean(item.locked);
        const canManage = !deleted && !locked && (item.actorId === selfId || isOwner);
        const pastMemberIds = [...new Set([item.payerId, ...item.shares.map(share => share.userId)])]
          .filter(id => !members.some(member => member.userId === id));
        const editMembers = [
          ...members,
          ...pastMemberIds.map(userId => ({ userId, role: 'past' })),
        ];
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
          {item.shares.map(share => <Line
            key={share.userId}
            text={name(share.userId) + ' · ' + moneyLabel(item.currency, share.amountMinor)}
          />)}
          {canManage && editingId === item.id && editMembers.length > 0 ? <ExpenseForm
            key={'edit/' + item.id}
            title="Edit expense"
            submitLabel="Save changes"
            initial={draftFromExpense(item, editMembers, item.currency)}
            members={editMembers}
            pastMemberIds={pastMemberIds}
            selfId={selfId}
            controls={props}
            saving={state.saving}
            currency={item.currency}
            onSubmit={async input => {
              const saved = await controller.edit(item.id, input);
              if (saved) setEditingId(undefined);
              return saved;
            }}
            onCancel={() => setEditingId(undefined)}
          /> : canManage && confirmDeleteId === item.id ? <>
            <Line text="Delete this expense? It stays in history and is removed from balances." />
            <Button
              label="Confirm delete"
              press={() => {
                void controller.remove(item.id).then(ok => {
                  if (ok) setConfirmDeleteId(undefined);
                });
              }}
              disabled={state.saving}
            />
            <Button
              label="Cancel"
              press={() => setConfirmDeleteId(undefined)}
              disabled={state.saving}
            />
          </> : canManage && <>
            <Button
              label={'Edit · ' + item.description}
              press={() => {
                setConfirmDeleteId(undefined);
                setEditingId(item.id);
              }}
              disabled={state.saving}
            />
            <Button
              label={'Delete · ' + item.description}
              press={() => {
                setEditingId(undefined);
                setConfirmDeleteId(item.id);
              }}
              disabled={state.saving}
            />
          </>}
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
    />;
  }

  return <>
    {status}
    {ready && <>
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
    </>}
  </>;
}
