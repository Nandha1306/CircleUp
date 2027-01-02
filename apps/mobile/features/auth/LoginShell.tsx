import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { LoginController } from './controller';
import type { MobileConfig } from './config';
import { GroupScreen, type GroupPollTarget, type GroupSlots } from '../shell/GroupScreen';
import { ParentLinking } from '../../../../packages/member-ui/guardians';
import { memberControls } from '../../MemberControls';
import { controllerGuardianApi } from './parent-links';
import { backAction, subscribeBack } from './backPolicy';
import { MobileInbox } from './MobileInbox';
import { useUnread } from './useUnread';
import { PhoneNotifications } from '../notifications/PhoneNotifications';
import type { PendingInvitation } from '../links/InvitationLink';
import { PendingInvitation as InvitationPreview } from '../links/PendingInvitation';
import { MobilePreferences } from './MobilePreferences';
import { AnsweringCall, type Answering } from '../calls/answering';
import { PhoneRinging } from '../calls/PhoneRinging';
import { Bubbles, Pill, PhoneShell } from '../shell/phoneUi';
import { createPollTarget, shouldClearSelectedGroup } from './pollNavigation';

/** Draw the shared button style. */
function Button({
  label,
  onPress,
  disabled = false,
  secondary = false,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.secondary,
        (disabled || pressed) && styles.dim,
      ]}
    >
      <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{label}</Text>
    </Pressable>
  );
}

/** Draw a labelled text input. */
function Field({ label, ...props }: React.ComponentProps<typeof TextInput> & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        {...props}
        accessibilityLabel={label}
        placeholderTextColor="#5a5e72"
        style={styles.input}
      />
    </View>
  );
}

/** Show the right sign-in, profile or circles screen for the current session. */
export function LoginShell({
  controller,
  config,
  slots,
  community,
  invitation,
  invitationHandled,
}: {
  controller: LoginController;
  config: MobileConfig;
  slots?: GroupSlots;
  community?: (openGroup?: string) => React.ReactNode;
  invitation?: PendingInvitation;
  invitationHandled?: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const guardianEpoch = controller.sessionEpoch;

  const guardianApi = useMemo(
    () => controllerGuardianApi(controller, config.baseUrl),
    [controller, config.baseUrl, guardianEpoch],
  );

  const [signup, setSignup] = useState(false);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [region, setRegion] = useState('IN');
  const [consent, setConsent] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [inboxOpen, setInboxOpen] = useState(false);
  const openPhoneInbox = useCallback(() => {
    setSettingsOpen(false);
    // An open circle handles Back itself, so leave it or Back would exit the app.
    setSelectedId(undefined);
    setPollTarget(undefined);
    setInboxOpen(true);
  }, []);
  // Belongs to the inbox: it counts only while the inbox is open, and opening the inbox resets it.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const savingSettings = useRef(false);
  const [communityOpen, setCommunityOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [bar, setBar] = useState<React.ReactNode>();
  const phoneShell = useMemo(() => ({ setBar, creating }), [creating]);
  const [selectedId, setSelectedId] = useState<string>();
  const [pollTarget, setPollTarget] = useState<GroupPollTarget>();
  const [pollRequest, setPollRequest] = useState(0);
  const [awaitingPollGroup, setAwaitingPollGroup] = useState(false);
  const [answering, setAnswering] = useState<Answering>();
  const [inCall, setInCall] = useState(false);
  const unread = useUnread(
    controller,
    config.baseUrl,
    config.mode === 'gateway' && state.screen === 'groups' && !inboxOpen && !communityOpen && !selectedId,
  );
  // Outlives the join, so the circle stays open after the call has been picked up.
  const [callGroup, setCallGroup] = useState<string>();

  const openCall = useCallback((call: Answering) => {
    setInboxOpen(false);
    setSelectedId(undefined);
    setPollTarget(undefined);
    setAnswering(call);
    setCallGroup(call.groupId);
    setCommunityOpen(true);
  }, []);
  const answeringCall = useMemo(
    () => ({
      call: answering,
      joined: () => setAnswering(undefined),
      joinStarted: (groupId: string, callId: string) => openCall({ groupId, callId }),
      inCall,
      setInCall,
    }),
    [answering, openCall, inCall],
  );

  // The countdown is display-only. Identity remains responsible for OTP expiry,
  // attempts and server throttling. Clear codes/profile inputs after sign-in.
  useEffect(() => {
    if (state.screen !== 'code') return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state.screen]);

  // Refresh on resume so backgrounded screens do not retain an unchecked
  // session or membership snapshot when the app becomes active again.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', status => {
      if (status === 'active') void controller.loadGroups();
    });

    return () => subscription.remove();
  }, [controller]);

  useEffect(() => {
    if (state.screen !== 'groups') {
      setSelectedId(undefined);
      setPollTarget(undefined);
      setAwaitingPollGroup(false);
      setCommunityOpen(false);
      setInboxOpen(false);
      setAnswering(undefined);
      setInCall(false);
      setCallGroup(undefined);
    }

    if (state.screen === 'groups' || state.screen === 'waiting') {
      setCode('');
      setName('');
      setBirthDate('');
      setRegion('IN');
      setConsent(false);
      setEmail('');
      setSignup(false);
    }

    if (state.screen === 'email' && state.signupRequired) {
      setSignup(true);
      setCode('');
      setConsent(false);
    }

    if (state.screen === 'email' && !state.signupRequired) {
      setCode('');
      setName('');
      setBirthDate('');
      setRegion('IN');
      setConsent(false);
      setSignup(false);
    }
  }, [state.screen, state.signupRequired]);

  const selected = state.groups.find(group => group.id === selectedId);

  useEffect(() => {
    if (
      shouldClearSelectedGroup({
        selectedId,
        found: Boolean(selected),
        refreshing: state.busy || awaitingPollGroup,
        pendingPollGroupId: pollTarget?.groupId,
      })
    ) {
      setSelectedId(undefined);
      setPollTarget(undefined);
    }
  }, [awaitingPollGroup, pollTarget?.groupId, selected, selectedId, state.busy]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;

    const route =
      state.screen !== 'groups'
        ? state.screen
        : inboxOpen || communityOpen
          ? 'community'
          : selected
            ? 'group-overview'
            : 'circles';

    const action = backAction(route, state.busy);
    if (selected) return;

    const subscription = subscribeBack(
      listener => BackHandler.addEventListener('hardwareBackPress', listener),
      action,
      {
        'edit-email': () => {
          setCode('');
          controller.editEmail();
        },
        circles: () => {
          if (inboxOpen && settingsOpen) {
            if (!savingSettings.current) setSettingsOpen(false);
            return;
          }

          if (inboxOpen) {
            setInboxOpen(false);
            void controller.loadGroups();
            return;
          }

          setSelectedId(undefined);

          if (communityOpen) {
            setCommunityOpen(false);
            void controller.loadGroups();
          }
        },
      },
    );

    return () => subscription?.remove();
  }, [communityOpen, controller, inboxOpen, selected, settingsOpen, state.busy, state.screen]);

  const resendSeconds = Math.max(0, Math.ceil((state.resendAt - clock) / 1000));

  return (
    <AnsweringCall.Provider value={answeringCall}>
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="dark-content" />
      {/* Android does not shrink an edge-to-edge window for the keyboard, so both systems need this. */}
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        {/* Outside the scrolling page, so a call is visible wherever the person has scrolled. */}
        {state.screen === 'groups' && config.mode === 'gateway' && (
          <PhoneRinging
            controller={controller}
            origin={new URL(config.baseUrl).origin}
            answer={openCall}
          />
        )}
        <ScrollView style={styles.flex} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
          <View style={styles.container}>
            <View style={styles.brandRow}>
              <View style={styles.mark} />
              <Text style={styles.brand}>CircleUp</Text>
              {config.mode === 'mock' && (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>Demo API</Text>
                </View>
              )}
            </View>
            {state.restoring ? (
              <View style={{ gap: 16, paddingTop: 48 }}>
                {state.restoring === 'trying'
                  ? <ActivityIndicator color="#17192f" accessibilityLabel="Opening CircleUp" />
                  : <>
                    <Text accessibilityRole="alert" style={{ textAlign: 'center' }}>{state.error}</Text>
                    <Button label="Try again" disabled={state.busy} onPress={() => void controller.restore()} />
                    <Button secondary label="Sign in with email" onPress={() => controller.forgetSavedSession()} />
                  </>}
              </View>
            ) : state.screen === 'waiting' ? (
              <>
                <ParentLinking key={guardianEpoch} {...memberControls} api={guardianApi} waiting />
                <Button
                  secondary
                  label="Sign out"
                  disabled={state.busy}
                  onPress={() => {
                    void controller.logout();
                  }}
                />
              </>
            ) : state.screen === 'groups' ? (
              <>
                <View style={styles.topline}>
                  <Text style={styles.eyebrow}>YOUR CIRCLE</Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void controller.logout();
                    }}
                    style={styles.textAction}
                  >
                    <Text style={styles.link}>Sign out</Text>
                  </Pressable>
                </View>
                {invitation && invitationHandled && <InvitationPreview
                  key={invitation.request}
                  invitation={invitation}
                  controller={controller}
                  baseUrl={config.baseUrl}
                  handled={invitationHandled}
                />}
                {config.mode === 'gateway' && <PhoneNotifications
                  key={guardianEpoch}
                  controller={controller}
                  baseUrl={config.baseUrl}
                  openInbox={openPhoneInbox}
                  visible={inboxOpen && settingsOpen}
                  home={!inboxOpen && !communityOpen && !selected}
                />}
                {inboxOpen && settingsOpen ? (
                  <MobilePreferences
                    controller={controller}
                    baseUrl={config.baseUrl}
                    close={() => setSettingsOpen(false)}
                    saving={savingSettings}
                  />
                ) : inboxOpen ? (
                  <MobileInbox
                    controller={controller}
                    baseUrl={config.baseUrl}
                    close={() => {
                      setInboxOpen(false);
                      setPollTarget(undefined);
                      void controller.loadGroups();
                    }}
                    openSettings={() => setSettingsOpen(true)}
                    openPoll={({ groupId, pollId }) => {
                      const target = createPollTarget(groupId, pollId, pollRequest);
                      if (!target) return;
                      setPollRequest(target.requestId);
                      setPollTarget(target);
                      setAwaitingPollGroup(true);
                      setInboxOpen(false);
                      setCommunityOpen(false);
                      setSelectedId(groupId);
                      void controller.loadGroups().finally(() => {
                        setAwaitingPollGroup(false);
                      });
                    }}
                  />
                ) : communityOpen && community ? (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Back to my circles"
                      onPress={() => {
                        setCommunityOpen(false);
                        setCallGroup(undefined);
                        setPollTarget(undefined);
                        void controller.loadGroups();
                      }}
                      style={styles.round}
                    >
                      <Text style={styles.roundText}>‹</Text>
                    </Pressable>
                    <PhoneShell.Provider value={phoneShell}>
                      {community(callGroup)}
                    </PhoneShell.Provider>
                  </>
                ) : selected ? (
                  <GroupScreen
                    key={selected.id}
                    group={selected}
                    onBack={() => {
                      setSelectedId(undefined);
                      setPollTarget(undefined);
                    }}
                    slots={slots}
                    openPoll={pollTarget?.groupId === selected.id ? pollTarget : undefined}
                  />
                ) : (
                  <>
                    <Text style={styles.title}>Your circles</Text>
                    {state.error && (
                      <Text
                        accessibilityRole="alert"
                        accessibilityLiveRegion="polite"
                        style={styles.error}
                      >
                        {state.error}
                      </Text>
                    )}
                    {state.busy && (
                      <View style={styles.loading}>
                        <ActivityIndicator color="#17192f" />
                        <Text style={styles.hint}>Loading your groups…</Text>
                      </View>
                    )}
                    {config.mode === 'gateway' && (
                      <Button
                        label={unread ? `Notifications (${unread} unread)` : 'Notifications'}
                        disabled={state.busy}
                        onPress={() => {
                          setSettingsOpen(false);
                          setInboxOpen(true);
                        }}
                      />
                    )}
                    <Bubbles
                      groups={state.groups}
                      disabled={false}
                      open={groupId => {
                        setPollTarget(undefined);
                        if (!community) {
                          setSelectedId(groupId);
                          return;
                        }
                        setCreating(false);
                        setCallGroup(groupId);
                        setCommunityOpen(true);
                      }}
                    />
                    {!state.busy && !state.error && !state.groups.length && (
                      <View style={styles.card}>
                        <Text style={styles.cardTitle}>Your next circle starts here</Text>
                        <Text style={styles.subtitle}>
                          Groups you create or join will appear here.
                        </Text>
                      </View>
                    )}
                    <View style={styles.actions}>
                      {community && <>
                        <Pill
                          label="New group"
                          disabled={state.busy}
                          press={() => {
                            setCreating(true);
                            setCallGroup(undefined);
                            setCommunityOpen(true);
                          }}
                        />
                        <Pill
                          tone="grey"
                          label="Invitations, family and account"
                          disabled={state.busy}
                          press={() => {
                            setCreating(false);
                            setCallGroup(undefined);
                            setCommunityOpen(true);
                          }}
                        />
                      </>}
                      <Button
                        secondary
                        label="Refresh groups"
                        disabled={state.busy}
                        onPress={() => {
                          void controller.loadGroups();
                        }}
                      />
                      {!!state.nextCursor && (
                        <Button
                          secondary
                          label="Load more"
                          disabled={state.busy}
                          onPress={() => {
                            void controller.loadGroups(true);
                          }}
                        />
                      )}
                    </View>
                  </>
                )}
              </>
            ) : (
              <>
                {state.screen === 'email' && (
                  <View style={styles.welcome}>
                    <Text style={styles.welcomeLabel}>YOUR PRIVATE SPACE</Text>
                    <Text style={styles.welcomeTitle}>Closer, wherever life takes you.</Text>
                    {[
                      ['01  Your circles', 'Create groups and bring people together.'],
                      ['02  Live location', 'Share your whereabouts on your terms.'],
                      ['03  Shared memories', 'Keep the little moments in one place.'],
                    ].map(([title, detail]) => (
                      <View key={title} style={styles.welcomeFeature}>
                        <Text style={styles.welcomeFeatureTitle}>{title}</Text>
                        <Text style={styles.welcomeLabel}>{detail}</Text>
                      </View>
                    ))}
                  </View>
                )}
                <Text style={styles.eyebrow}>BETTER, TOGETHER</Text>
                <Text style={styles.title}>
                  {state.signupRequired
                    ? 'When were you\nborn?'
                    : state.screen === 'code'
                    ? 'Check your\nemail.'
                    : signup
                      ? 'Make room for\nyour people.'
                      : 'Life is better\ntogether.'}
                </Text>
                <Text style={styles.subtitle}>
                  {state.signupRequired
                    ? 'We only use this to check age rules.'
                    : state.screen === 'code'
                    ? `Enter the six-digit code sent to ${state.email}.`
                    : 'Share moments. Stay connected. Start with your email.'}
                </Text>
                <View style={styles.card}>
                  {state.screen === 'email' ? (
                    <>
                      {!state.signupRequired && (
                        <View style={styles.modeRow}>
                          {[false, true].map(mode => (
                            <Pressable
                              key={String(mode)}
                              accessibilityRole="button"
                              accessibilityState={{ selected: signup === mode }}
                              disabled={state.busy}
                              onPress={() => setSignup(mode)}
                              style={[styles.mode, signup === mode && styles.modeSelected]}
                            >
                              <Text style={signup === mode ? styles.link : styles.hint}>
                                {mode ? 'Create account' : 'Sign in'}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
                      )}
                      <Field
                        label="Email address"
                        value={state.signupRequired ? state.email : email}
                        onChangeText={setEmail}
                        placeholder="you@example.com"
                        maxLength={254}
                        editable={!state.busy && !state.signupRequired}
                        keyboardType="email-address"
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="email"
                      />
                      {signup && (
                        <>
                          <Field
                            label="Your name"
                            value={name}
                            onChangeText={setName}
                            maxLength={80}
                            editable={!state.busy}
                            autoComplete="name"
                          />
                          <Field
                            label="Date of birth"
                            value={birthDate}
                            onChangeText={setBirthDate}
                            placeholder="YYYY-MM-DD"
                            maxLength={10}
                            editable={!state.busy}
                          />
                          <Text style={styles.hint}>
                            Your birth date is locked after registration. Identity checks the
                            current age policy.
                          </Text>
                          <Field
                            label="Country code"
                            value={region}
                            onChangeText={value => setRegion(value.toUpperCase())}
                            maxLength={2}
                            editable={!state.busy}
                            placeholder="IN"
                            autoCapitalize="characters"
                            autoCorrect={false}
                          />
                          <Pressable
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: consent, disabled: state.busy }}
                            disabled={state.busy}
                            onPress={() => setConsent(!consent)}
                            style={styles.consent}
                          >
                            <View style={[styles.checkbox, consent && styles.checked]}>
                              <Text style={styles.checkText}>{consent ? '✓' : ''}</Text>
                            </View>
                            <Text style={styles.consentText}>
                              I consent to creating my account and using group features.
                            </Text>
                          </Pressable>
                        </>
                      )}
                      <Button
                        label={
                          state.busy
                            ? 'Please wait…'
                            : state.signupRequired
                              ? 'Create account'
                              : 'Send sign-in code'
                        }
                        disabled={state.busy || (signup && !consent)}
                        onPress={() => {
                          setCode('');

                          const profile = {
                            displayName: name,
                            dateOfBirth: birthDate,
                            region,
                            consentVersion: config.consentVersion,
                          };

                          if (state.signupRequired) void controller.completeRegistration(profile);
                          else void controller.requestCode(email, signup ? profile : undefined);
                        }}
                      />
                      {state.signupRequired && (
                        <Button
                          secondary
                          label="Use a different email"
                          disabled={state.busy}
                          onPress={() => controller.editEmail()}
                        />
                      )}
                      <Text style={styles.hint}>A code, not another password to remember.</Text>
                    </>
                  ) : (
                    <>
                      <Field
                        label="Email code"
                        value={code}
                        onChangeText={value => setCode(value.replace(/\D/g, '').slice(0, 6))}
                        editable={!state.busy}
                        placeholder="000000"
                        keyboardType="number-pad"
                        maxLength={6}
                        autoComplete="one-time-code"
                        textContentType="oneTimeCode"
                      />
                      <Button
                        label={state.busy ? 'Please wait…' : 'Verify and continue'}
                        disabled={state.busy || code.length !== 6}
                        onPress={() => {
                          void controller.verify(code);
                        }}
                      />
                      <Button
                        secondary
                        label={resendSeconds ? `Resend in ${resendSeconds}s` : 'Resend code'}
                        disabled={state.busy || resendSeconds > 0}
                        onPress={() => {
                          setCode('');
                          void controller.resend();
                        }}
                      />
                      <Pressable
                        disabled={state.busy}
                        accessibilityRole="button"
                        onPress={() => {
                          setCode('');
                          controller.editEmail();
                        }}
                        style={styles.textAction}
                      >
                        <Text style={styles.link}>Use a different email</Text>
                      </Pressable>
                    </>
                  )}
                  {state.error && (
                    <Text
                      accessibilityRole="alert"
                      accessibilityLiveRegion="polite"
                      style={styles.error}
                    >
                      {state.error}
                    </Text>
                  )}
                </View>
                <Text style={styles.footer}>A little closer, wherever you are.</Text>
              </>
            )}
          </View>
        </ScrollView>
        {state.screen === 'groups' && !inboxOpen && communityOpen && bar}
      </KeyboardAvoidingView>
    </SafeAreaView>
    </AnsweringCall.Provider>
  );
}

const styles = StyleSheet.create({
  welcome: { backgroundColor: '#17192f', borderRadius: 26, padding: 24, gap: 16 },
  welcomeLabel: { color: '#ffcc2f', fontSize: 12, lineHeight: 18 },
  welcomeTitle: { color: '#f7f8fb', fontSize: 28, lineHeight: 35, fontWeight: '600' },
  welcomeFeature: { backgroundColor: '#292823', borderRadius: 12, padding: 12, gap: 4 },
  welcomeFeatureTitle: { color: '#f7f8fb', fontSize: 14, fontWeight: '600' },
  safe: {
    flex: 1,
    backgroundColor: '#ffffff',
    // React Native's core SafeAreaView does not inset Android edge-to-edge content.
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 0) : 0,
  },
  flex: { flex: 1 },
  page: {
    flexGrow: 1,
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 40,
    alignItems: 'center',
  },
  container: { width: '100%', maxWidth: 520, gap: 18 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 28 },
  mark: { width: 30, height: 30, borderRadius: 15, borderWidth: 7, borderColor: '#ffcc2f' },
  round: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#f2f3f7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundText: { color: '#17192f', fontSize: 28, lineHeight: 32 },
  brand: { color: '#17192f', fontWeight: '700', fontSize: 22 },
  badge: {
    marginLeft: 'auto',
    borderRadius: 20,
    backgroundColor: '#DDF2EE',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  badgeText: { color: '#087767', fontSize: 12, fontWeight: '600' },
  eyebrow: { fontSize: 11, letterSpacing: 2.1, fontWeight: '700', color: '#5a5e72' },
  title: { color: '#17192f', fontSize: 39, lineHeight: 46, fontWeight: '700', letterSpacing: -1.2 },
  subtitle: { color: '#5a5e72', fontSize: 16, lineHeight: 24 },
  card: {
    gap: 18,
    borderRadius: 24,
    backgroundColor: '#FFFFFF',
  },
  cardTitle: { color: '#17192f', fontSize: 20, fontWeight: '600' },
  field: { gap: 8 },
  label: { color: '#35312B', fontWeight: '600', fontSize: 13 },
  input: {
    backgroundColor: '#f7f8fb',
    borderWidth: 1,
    borderColor: '#8b8fa3',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 14,
    fontSize: 16,
    color: '#17192f',
    minHeight: 50,
  },
  modeRow: { flexDirection: 'row', backgroundColor: '#f2f3f7', borderRadius: 12, padding: 4 },
  mode: { flex: 1, paddingVertical: 10, alignItems: 'center', borderRadius: 9 },
  modeSelected: { backgroundColor: '#FFFFFF' },
  link: { color: '#17192f', fontWeight: '600', fontSize: 14 },
  hint: { color: '#5a5e72', fontSize: 13, lineHeight: 20 },
  button: {
    backgroundColor: '#17192f',
    borderRadius: 26,
    minHeight: 52,
    padding: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: { color: '#FFFFFF', fontWeight: '600', fontSize: 15 },
  secondary: { backgroundColor: '#f2f3f7' },
  secondaryText: { color: '#17192f' },
  dim: { opacity: 0.5 },
  consent: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 5 },
  checkbox: {
    width: 24,
    height: 24,
    borderWidth: 1,
    borderColor: '#BBAA91',
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checked: { backgroundColor: '#17192f', borderColor: '#17192f' },
  checkText: { color: '#FFFFFF', fontWeight: '700' },
  consentText: { flex: 1, fontSize: 13, lineHeight: 20, color: '#5a5e72' },
  textAction: { paddingVertical: 12, alignItems: 'center' },
  error: {
    color: '#A51E32',
    backgroundColor: '#FFF0F2',
    padding: 14,
    borderRadius: 12,
    lineHeight: 21,
    fontSize: 14,
  },
  footer: { textAlign: 'center', color: '#5a5e72', fontSize: 12, marginTop: 5 },
  topline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  loading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  actions: { gap: 10 },
});
