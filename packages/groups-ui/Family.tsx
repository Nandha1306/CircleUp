import React, { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { createFamilyApi, type ChildCircle, type FamilyChild } from './family-api';
import { JoinApprovals } from './JoinApprovals';
import { createParentPaymentApi, parentPaymentKey, type ParentPayment } from '../expenses-ui/parent-payments-api';
import { formatCurrency } from '../expenses-ui/form';
import { NotificationLock } from './NotificationLock';
import { type DetailPanelComponent } from '../member-ui/DetailPanel';

/** Parent dashboard: join requests, each linked teen and the circles they are in. */
export function Family({
  origin,
  notificationsOrigin,
  expensesOrigin,
  session,
  Button,
  Line,
  embedded = false,
  Card = React.Fragment,
  section = 'all',
  Panel,
}: {
  origin: string;
  notificationsOrigin?: string;
  expensesOrigin?: string;
  session: MemberSessionAccess;
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Line: ComponentType<{ text: string }>;
  /** Below the circles screen, which already lists the requests; stay silent without teens. */
  embedded?: boolean;
  Card?: ComponentType<{ children?: ReactNode }>;
  section?: 'all' | 'children' | 'payments';
  Panel?: DetailPanelComponent;
}) {
  const api = useMemo(() => createFamilyApi({ origin, notificationsOrigin, session }), [origin, notificationsOrigin, session]);
  const paymentApi = useMemo(() => createParentPaymentApi({origin:expensesOrigin??origin,session}),[expensesOrigin,origin,session]);
  const [children, setChildren] = useState<FamilyChild[]>();
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  // The removal waiting for a second press, written as child id + circle id.
  const [confirming, confirm] = useState('');
  const [selectedChild, selectChild] = useState<string>();
  const [paymentRequests,setPaymentRequests]=useState<ParentPayment[]>();
  const [paymentMessage,setPaymentMessage]=useState('');
  const [paymentBusy,setPaymentBusy]=useState(false);
  const paymentKeys=useRef(new Map<string,string>());
  const mounted=useRef(true);
  const [paymentVersion,setPaymentVersion]=useState(0);
  const [paymentCursor,setPaymentCursor]=useState<string>(); const [nextPaymentCursor,setNextPaymentCursor]=useState<string>();

  // "current" stops a slow reply from updating a screen that has moved on.
  useEffect(() => {
    let current = true;

    api.children().then(
      items => {
        if (current) setChildren(items);
      },
      error => {
        if (current) say(error instanceof Error ? error.message : 'Family could not be loaded.');
      },
    );

    return () => {
      current = false;
    };
  }, [api, version]);

  useEffect(()=>{let current=true;const abort=new AbortController();
    paymentApi.inbox(abort.signal,paymentCursor).then(result=>{if(current){setPaymentRequests(old=>paymentCursor?[...(old??[]),...result.items]:result.items);setNextPaymentCursor(result.nextCursor);}},error=>{if(current)setPaymentMessage(error instanceof Error?error.message:'Payment requests could not be loaded.');});
    return()=>{current=false;abort.abort();};
  },[paymentApi,paymentVersion,paymentCursor]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

  async function decidePayment(item:ParentPayment,decision:'approve'|'decline') {
    setPaymentBusy(true);setPaymentMessage('');
    const key=paymentKeys.current.get(item.id+decision)??parentPaymentKey();paymentKeys.current.set(item.id+decision,key);
    try {
      await paymentApi.decide(item.id,decision,key);
      if(!mounted.current)return;
      paymentKeys.current.delete(item.id+decision);setPaymentMessage(decision==='approve'?'Payment recorded as pending. The person owed must confirm receipt.':'Payment request declined.');
      setPaymentVersion(value=>value+1);
    } catch(error) { if(mounted.current)setPaymentMessage(error instanceof Error?error.message:'The request could not be decided. Refresh and try again.'); }
    finally {if(mounted.current)setPaymentBusy(false);}
  }

  /** Clear the message and confirmation, then load the teens again. */
  function refresh() {
    say('');
    confirm('');
    setVersion(value => value + 1);
  }

  /** Take the teen out of one circle, then show the list the server now has. */
  async function remove(child: FamilyChild, circle: ChildCircle) {
    setBusy(true);

    try {
      await api.remove(child.id, circle.id);
      refresh();
      say(`${child.displayName} was removed from ${circle.name}.`);
    } catch (error) {
      confirm('');
      say(error instanceof Error ? error.message : `${child.displayName} could not be removed.`);
    } finally {
      setBusy(false);
    }
  }

  /** Say yes or no to the teacher seeing this teen's position in one class. */
  async function allowLocation(child: FamilyChild, circle: ChildCircle, allow: boolean) {
    setBusy(true);

    try {
      await api.allowLocation(child.id, circle.id, allow);
      refresh();
      say(allow
        ? `The teacher of ${circle.name} can see ${child.displayName} while they choose to share.`
        : `The teacher of ${circle.name} can no longer see ${child.displayName}.`);
    } catch (error) {
      say(error instanceof Error ? error.message : 'The choice could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  if (embedded && !children?.length) return null;

  return (
    <>
      {message && <Line text={message} />}
      {section !== 'payments' && !embedded && (
        <JoinApprovals
          Button={Button}
          Line={Line}
          Panel={Panel}
          version={version}
          load={api.approvals}
          empty="Nothing to approve. Join requests from your teens show here."
          decide={async (id, decision) => {
            await api.decide(id, decision);
            setVersion(value => value + 1);
          }}
        />
      )}
      {section !== 'payments' && <>
      {!children && !message && <Line text="Loading your family…" />}
      {children?.length === 0 && <Line text="No teens are linked to your account yet." />}
      {children?.map(child => {
        const settings = <>
          <NotificationLock
            childId={child.id}
            childName={child.displayName}
            sessionKey={session.identity?.userId}
            api={api}
            Button={Button}
            Line={Line}
          />
          {child.groups.map(circle => {
            const key = child.id + circle.id;

            return (
              <React.Fragment key={circle.id}>
                <Line
                  text={
                    `${circle.name} · Members: ${circle.memberCount}` +
                    (circle.role === 'owner' ? ` · ${child.displayName} owns this circle` : '')
                  }
                />
                {circle.teacherMaySeeLocation !== undefined && (
                  <Button
                    disabled={busy}
                    label={
                      circle.teacherMaySeeLocation
                        ? `Stop the teacher of ${circle.name} seeing ${child.displayName}`
                        : `Let the teacher of ${circle.name} see ${child.displayName} when they share`
                    }
                    press={() => void allowLocation(child, circle, !circle.teacherMaySeeLocation)}
                  />
                )}
                {circle.role === 'member' && confirming !== key && (
                  <Button
                    disabled={busy}
                    label={`Remove ${child.displayName} from ${circle.name}`}
                    press={() => confirm(key)}
                  />
                )}
                {confirming === key && (
                  <>
                    <Line
                      text={`${child.displayName} will lose access to ${circle.name}. Joining again needs a new invitation and your approval.`}
                    />
                    <Button disabled={busy} label="Yes, remove" press={() => void remove(child, circle)} />
                    <Button disabled={busy} label="Keep" press={() => confirm('')} />
                  </>
                )}
              </React.Fragment>
            );
          })}
        </>;
        return <Card key={child.id}>
          <Line text={child.displayName + (child.groups.length ? '' : ' · Not in any circle')} />
          {Panel ? <>
            <Button label={`${child.displayName}’s settings`} disabled={busy} press={() => selectChild(child.id)} />
            {selectedChild === child.id && <Panel title={`${child.displayName}’s settings`} open
              onClose={() => { if (!busy) { selectChild(undefined); confirm(''); } }}>{settings}</Panel>}
          </> : settings}
        </Card>;
      })}
      </>}
      {section !== 'children' && <>
      <Line text="Parent payment requests" />
      <Button disabled={paymentBusy} label="Refresh payment requests" press={()=>{setPaymentMessage('');setPaymentRequests(undefined);setPaymentCursor(undefined);setPaymentVersion(value=>value+1);}} />
      {!paymentRequests&&<Line text="Loading payment requests…" />}
      {paymentRequests?.length===0&&<Line text="No payment requests." />}
      {paymentMessage&&<Line text={paymentMessage} />}
      {paymentRequests?.map(item=>{
        const child=children?.find(value=>value.id===item.childId);
        return <Card key={item.id}>
          <Line text={`${child?.displayName??'Your child'} · ${formatCurrency(item.amountMinor,item.currency)} · ${item.status}`} />
          {item.status==='pending'&&<>
            <Button disabled={paymentBusy} label="Approve payment request" press={()=>void decidePayment(item,'approve')} />
            <Button disabled={paymentBusy} label="Decline payment request" press={()=>void decidePayment(item,'decline')} />
          </>}
        </Card>;
      })}
      {nextPaymentCursor&&<Button disabled={paymentBusy} label="Load more payment requests" press={()=>setPaymentCursor(nextPaymentCursor)} />}
      </>}
      <Button disabled={busy} label="Refresh family" press={refresh} />
    </>
  );
}
