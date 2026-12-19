import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BookCheck,
  CalendarDays,
  LayoutDashboard,
  ListTodo,
  LogOut,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Timer,
  X,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  auth,
  buildStudentUser,
  consumeGoogleRedirectResult,
  ensureUserProfileDoc,
  notifyAuthSessionChanged,
  signOutFirebase,
} from './firebase';
import type { ActiveTab, AssignmentFilter, StudentUser } from './types';
import {
  RESET_PASSWORD_PATH,
  VERIFY_EMAIL_PATH,
  parseEmailActionParams,
} from './utils/auth';
import {
  AUTH_BROADCAST_CHANNEL_NAME,
  isCrossTabUidMismatch,
  parseCrossTabAuthMessage,
} from './utils/sessionIsolation';
import { sanitizeUiErrorMessage } from './utils/errorSanitization';
import { clearUserLocalStorageOnLogout } from './utils/storage';
import { PlannerProvider, usePlanner } from './context/PlannerContext';
import { AuthScreen } from './components/AuthScreen';
import { EmailVerificationPage } from './components/EmailVerificationPage';
import { ResetPasswordPage } from './components/ResetPasswordPage';
import { AssignmentCard } from './components/AssignmentCard';
import { AssignmentFormModal } from './components/AssignmentFormModal';
import { OverviewPerformanceSection } from './components/OverviewPerformanceSection';
import { ScheduleNoticeRail } from './components/ScheduleNoticeRail';
import { QuickTodoCard } from './components/QuickTodoCard';
import { StudyPlanView } from './components/StudyPlanView';
import { StudyCoachChat } from './components/StudyCoachChat';
import { PomodoroTimer } from './components/PomodoroTimer';
import { OfflineBanner, PWAInstallButton } from './components/PWAInstallButton';

const FILTER_OPTIONS: { value: AssignmentFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'completed', label: 'Completed' },
];

const SIDEBAR_NAV: {
  id: ActiveTab;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'assignments', label: 'Dashboard', Icon: LayoutDashboard },
  { id: 'plan', label: 'Study Plan', Icon: CalendarDays },
  { id: 'focus', label: 'Focus Time', Icon: Timer },
  { id: 'coach', label: 'Study Coach', Icon: MessageSquare },
];

const PlannerWorkspace: React.FC<{ onLogout: () => Promise<void> }> = ({
  onLogout,
}) => {
  const {
    user,
    assignments,
    filteredAssignments,
    pendingAssignments,
    stats,
    filter,
    searchQuery,
    activeTab,
    now,
    notificationPermission,
    syncStatus,
    subscriptionError,
    setActiveTab,
    setFilter,
    setSearchQuery,
    openAssignmentModal,
    toggleAssignmentDone,
    deleteAssignment,
    loadSampleAssignments,
    focusAssignment,
    requestNotifications,
    retrySync,
    resolveStudyPlanConflict,
  } = usePlanner();

  const pomodoroRef = useRef<HTMLDivElement | null>(null);
  const assignmentsListRef = useRef<HTMLDivElement | null>(null);

  if (!user) return null;

  const scrollToAssignments = () => {
    assignmentsListRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  };

  const scrollToPomodoroOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1280) {
      pomodoroRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    }
  };

  const rawSyncAlertMessage = syncStatus.lastError || subscriptionError;
  const syncAlertMessage = rawSyncAlertMessage
    ? sanitizeUiErrorMessage(
        rawSyncAlertMessage,
        'Cloud sync encountered an issue. Working from your saved device copy.'
      )
    : null;

  return (
    <div className="min-h-screen bg-[#F8F9FB] text-[#111827] flex flex-col md:flex-row">
      {/* Dark Charcoal Sidebar */}
      <aside
        aria-label="Sidebar navigation"
        className="hidden md:flex md:w-[232px] lg:w-[244px] md:shrink-0 md:flex-col md:sticky md:top-0 md:h-screen bg-[#222325] text-white"
      >
        {/* Top Mascot Logo + Brand Lockup */}
        <div className="px-6 pt-6 pb-5 border-b border-white/[0.07]">
          <button
            type="button"
            onClick={() => setActiveTab('assignments')}
            aria-label="OnTime"
            className="flex items-center gap-3 text-left shrink-0"
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#EEF3F8] p-1 shrink-0">
              <img
                src="/ontime-mascot-logo.svg"
                alt="OnTime logo"
                className="h-9 w-9 object-contain"
              />
            </div>
            <div className="min-w-0">
              <p className="font-display text-base font-bold tracking-tight text-white">
                OnTime
              </p>
              <p className="truncate text-xs font-medium text-[#E5E7EB]">
                {user.name}
              </p>
              {user.email && (
                <p className="truncate text-[10px] text-[#9CA3AF]">
                  {user.email}
                </p>
              )}
            </div>
          </button>
        </div>

        {/* Navigation Items */}
        <nav aria-label="Primary" className="flex-1 space-y-1.5 px-4 py-6">
          {SIDEBAR_NAV.map(({ id, label, Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                aria-current={isActive ? 'page' : undefined}
                className={`flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'font-semibold text-white bg-white/[0.06]'
                    : 'font-normal text-[#9CA3AF] hover:text-white hover:bg-white/[0.04]'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isActive ? 'text-white' : 'text-[#9CA3AF]'
                  }`}
                  aria-hidden="true"
                />
                <span>{label}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => {
              setActiveTab('assignments');
              scrollToAssignments();
            }}
            className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-normal text-[#9CA3AF] hover:text-white hover:bg-white/[0.04] transition-colors whitespace-nowrap shrink-0"
          >
            <ListTodo className="h-4 w-4 shrink-0 text-[#9CA3AF]" aria-hidden="true" />
            <span>Assignments</span>
          </button>

          {notificationPermission === 'default' && (
            <button
              type="button"
              onClick={() => {
                void requestNotifications();
              }}
              className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-normal text-[#9CA3AF] hover:text-white hover:bg-white/[0.04] transition-colors whitespace-nowrap shrink-0"
            >
              <Bell className="h-4 w-4 shrink-0 text-[#9CA3AF]" aria-hidden="true" />
              <span>Notifications</span>
            </button>
          )}
        </nav>

        {/* Bottom PWA & Logout */}
        <div className="px-4 pb-6 pt-3 border-t border-white/[0.07] space-y-2.5">
          <PWAInstallButton />

          <button
            type="button"
            onClick={() => {
              void onLogout();
            }}
            className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-normal text-[#9CA3AF] hover:text-white hover:bg-white/[0.04] transition-colors whitespace-nowrap"
          >
            <LogOut className="h-4 w-4 shrink-0 text-[#9CA3AF]" aria-hidden="true" />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="flex-1 min-w-0 flex flex-col pb-24 md:pb-10">
        <OfflineBanner />

        {/* Mobile Sticky Top Header */}
        <header className="md:hidden sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 backdrop-blur-md">
          <div className="flex h-14 items-center justify-between gap-3 px-4">
            <button
              type="button"
              onClick={() => setActiveTab('assignments')}
              aria-label="OnTime"
              className="flex items-center gap-2 shrink-0"
            >
              <img
                src="/ontime-mascot-logo.svg"
                alt="OnTime logo"
                className="h-9 w-9 object-contain"
              />
              <span className="font-display text-base font-bold text-[#111827]">
                OnTime
              </span>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              <PWAInstallButton />
              <button
                type="button"
                onClick={() => {
                  void onLogout();
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-[#374151] hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5 text-[#6B7280]" aria-hidden="true" />
                <span>Logout</span>
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1220px] px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
          {/* Top Search & Primary Actions Row */}
          <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-md">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B7280]"
                aria-hidden="true"
              />
              <label htmlFor="assignment-search" className="sr-only">
                Search assignments
              </label>
              <input
                id="assignment-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search assignments or subjects..."
                className="h-11 w-full rounded-xl bg-white pl-10 pr-9 text-sm text-[#111827] placeholder:text-[#9CA3AF] shadow-[0_2px_10px_rgba(15,23,42,0.03)] border border-slate-100 focus:border-[#2456F5] focus:outline-none focus:ring-2 focus:ring-[#2456F5]/15"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#9CA3AF] hover:text-[#374151]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {activeTab !== 'plan' && (
                <button
                  type="button"
                  onClick={() => setActiveTab('plan')}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-[#111827] hover:bg-slate-50 transition-colors shadow-[0_2px_10px_rgba(15,23,42,0.03)] whitespace-nowrap shrink-0"
                >
                  <Sparkles className="h-4 w-4 text-[#2456F5]" aria-hidden="true" />
                  <span>Plan my week</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => openAssignmentModal(null)}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#2456F5] px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-[#1D4ED8] transition-colors shadow-sm whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Add assignment</span>
              </button>
            </div>
          </header>

          {/* Distinct unresolved study plan conflict notice (never cleared by Retry sync or online events) */}
          {syncStatus.studyPlanConflict && (
            <div
              role="alert"
              data-testid="study-plan-conflict-banner"
              className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-semibold">
                  Study plan sync conflict — both versions are safely preserved
                </p>
                <p>{syncStatus.studyPlanConflict.message}</p>
                {syncStatus.studyPlanConflict.queuedLocalPlans &&
                  syncStatus.studyPlanConflict.queuedLocalPlans.length > 0 && (
                    <p className="text-[11px] text-rose-800">
                      {syncStatus.studyPlanConflict.queuedLocalPlans.length} newer local{' '}
                      {syncStatus.studyPlanConflict.queuedLocalPlans.length === 1
                        ? 'edit is'
                        : 'edits are'}{' '}
                      also saved while this conflict awaits review.
                    </p>
                  )}
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => resolveStudyPlanConflict('keep_local')}
                  className="inline-flex items-center rounded-lg bg-rose-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 transition-colors whitespace-nowrap"
                >
                  Keep my version
                </button>
                {syncStatus.studyPlanConflict.queuedLocalPlans &&
                  syncStatus.studyPlanConflict.queuedLocalPlans.length > 0 && (
                    <button
                      type="button"
                      onClick={() => resolveStudyPlanConflict('keep_latest_local')}
                      className="inline-flex items-center rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-900 hover:bg-rose-100 transition-colors whitespace-nowrap"
                    >
                      Keep latest draft
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => resolveStudyPlanConflict('keep_server')}
                  className="inline-flex items-center rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-900 hover:bg-rose-100 transition-colors whitespace-nowrap"
                >
                  Use cloud version
                </button>
              </div>
            </div>
          )}

          {/* Sync failure / retry state banner (ordinary errors only) */}
          {syncAlertMessage && (
            <div
              role="alert"
              className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900"
            >
              <span>
                Cloud sync notice: working from your saved device copy. ({syncAlertMessage})
              </span>
              {syncStatus.failedCount > 0 && (
                <button
                  type="button"
                  onClick={retrySync}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 transition-colors whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry sync</span>
                </button>
              )}
            </div>
          )}

          {/* DASHBOARD VIEW */}
          {activeTab === 'assignments' && (
            <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-12 xl:items-start">
              {/* Left Main Grid (Overview + Study Progress Bar Chart + Assignments) */}
              <div className="space-y-6 xl:col-span-8">
                <OverviewPerformanceSection
                  onScrollToAssignments={scrollToAssignments}
                />

                {/* Your Assignments List */}
                <section ref={assignmentsListRef} className="space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-base font-bold text-[#111827]">
                        Your assignments
                      </h2>
                      <p className="text-xs text-[#6B7280]">
                        {searchQuery
                          ? `Filtered by "${searchQuery}"`
                          : 'Sorted by earliest due date'}
                      </p>
                    </div>

                    <div
                      role="tablist"
                      aria-label="Filter assignments"
                      className="inline-flex rounded-xl bg-white p-1 shadow-[0_2px_10px_rgba(15,23,42,0.03)] border border-slate-100"
                    >
                      {FILTER_OPTIONS.map((opt) => {
                        const active = filter === opt.value;
                        const count =
                          opt.value === 'all'
                            ? assignments.length
                            : opt.value === 'pending'
                            ? pendingAssignments.length
                            : stats.completed;

                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setFilter(opt.value)}
                            className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                              active
                                ? 'bg-[#2456F5] text-white'
                                : 'text-[#6B7280] hover:text-[#111827]'
                            }`}
                          >
                            {opt.label} ({count})
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {filteredAssignments.length > 0 ? (
                    <div className="space-y-3" data-testid="assignment-list">
                      {filteredAssignments.map((assignment) => (
                        <AssignmentCard
                          key={assignment.id}
                          assignment={assignment}
                          now={now}
                          onToggleDone={toggleAssignmentDone}
                          onEdit={(item) => openAssignmentModal(item)}
                          onDelete={deleteAssignment}
                          onFocus={(item) => {
                            focusAssignment(item);
                            scrollToPomodoroOnMobile();
                          }}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-8 text-center shadow-[0_4px_20px_rgba(15,23,42,0.03)]">
                      <BookCheck
                        className="mx-auto h-9 w-9 text-[#2456F5]"
                        aria-hidden="true"
                      />
                      <h3 className="mt-3 font-display text-base font-semibold text-[#111827]">
                        {assignments.length === 0
                          ? 'No assignments yet'
                          : searchQuery
                          ? 'No matching assignments'
                          : `No ${filter} assignments`}
                      </h3>
                      <p className="mt-1 text-sm text-[#6B7280]">
                        {assignments.length === 0
                          ? 'Add your first assignment to start tracking deadlines and generating study plans.'
                          : searchQuery
                          ? 'Try clearing your search query or switching filter tabs.'
                          : 'Switch filter tabs or add a new assignment.'}
                      </p>
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => openAssignmentModal(null)}
                          className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#2456F5] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1D4ED8] transition-colors"
                        >
                          <Plus className="h-4 w-4" aria-hidden="true" />
                          <span>Add assignment</span>
                        </button>

                       
                      </div>
                    </div>
                  )}
                </section>
              </div>

              {/* Right Column: Task Schedule + Notice Board + Focus Time + Quick To-Do */}
              <div className="xl:col-span-4 space-y-6">
                <ScheduleNoticeRail
                  onFocusRequested={scrollToPomodoroOnMobile}
                />

                <div ref={pomodoroRef} className="scroll-mt-20">
                  <PomodoroTimer />
                </div>

                <QuickTodoCard />
              </div>
            </div>
          )}

          {/* DEDICATED STUDY PLAN VIEW */}
          {activeTab === 'plan' && (
            <div className="mt-6">
              <StudyPlanView />
            </div>
          )}

          {/* DEDICATED FOCUS TIME VIEW */}
          {activeTab === 'focus' && (
            <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
              <div className="lg:col-span-6">
                <PomodoroTimer />
              </div>

              <section
                aria-label="Pending focus queue"
                className="lg:col-span-6 rounded-2xl border border-slate-100 bg-white p-5 sm:p-6 shadow-[0_4px_20px_rgba(15,23,42,0.04)]"
              >
                <h2 className="font-display text-base font-bold text-[#111827]">
                  Focus queue
                </h2>
                <p className="mt-1 text-xs text-[#6B7280]">
                  Choose any pending assignment to start a 25-minute focus session.
                </p>

                {pendingAssignments.length > 0 ? (
                  <div className="mt-4 space-y-2.5">
                    {pendingAssignments.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-[#F8F9FB] px-4 py-3"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-display text-sm font-semibold text-[#111827]">
                            {item.title}
                          </p>
                          <p className="truncate text-xs text-[#6B7280]">
                            {item.subject}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => focusAssignment(item)}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#2456F5] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] transition-colors whitespace-nowrap shrink-0"
                        >
                          <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Focus</span>
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-4 text-sm text-[#6B7280]">
                    All assignments are completed. Start a general focus session anytime.
                  </p>
                )}
              </section>
            </div>
          )}

          {/* DEDICATED STUDY COACH VIEW */}
          {activeTab === 'coach' && (
            <div className="mt-6 max-w-3xl">
              <StudyCoachChat />
            </div>
          )}
        </main>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe"
      >
        <div className="grid h-16 grid-cols-5 items-center px-1">
          <button
            type="button"
            onClick={() => setActiveTab('assignments')}
            className={`flex h-full flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
              activeTab === 'assignments' ? 'text-[#2456F5]' : 'text-[#6B7280]'
            }`}
          >
            <LayoutDashboard className="h-5 w-5" aria-hidden="true" />
            <span>Tasks</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('plan')}
            className={`flex h-full flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
              activeTab === 'plan' ? 'text-[#2456F5]' : 'text-[#6B7280]'
            }`}
          >
            <CalendarDays className="h-5 w-5" aria-hidden="true" />
            <span>Plan</span>
          </button>

          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => openAssignmentModal(null)}
              aria-label="Add assignment"
              className="-mt-4 flex h-12 w-12 items-center justify-center rounded-full bg-[#2456F5] text-white shadow-lg shadow-[#2456F5]/30 ring-4 ring-white hover:bg-[#1D4ED8] transition-colors"
            >
              <Plus className="h-6 w-6" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('focus')}
            className={`flex h-full flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
              activeTab === 'focus' ? 'text-[#2456F5]' : 'text-[#6B7280]'
            }`}
          >
            <Timer className="h-5 w-5" aria-hidden="true" />
            <span>Focus</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('coach')}
            className={`flex h-full flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
              activeTab === 'coach' ? 'text-[#2456F5]' : 'text-[#6B7280]'
            }`}
          >
            <MessageSquare className="h-5 w-5" aria-hidden="true" />
            <span>Coach</span>
          </button>
        </div>
      </nav>

      {/* Add / Edit Modal */}
      <AssignmentFormModal />
    </div>
  );
};

export default function App() {
  const [user, setUser] = useState<StudentUser | null>(null);
  const [firebaseAuthReady, setFirebaseAuthReady] = useState(false);
  const [firebaseUid, setFirebaseUid] = useState<string | null>(null);
  const [authEpoch, setAuthEpoch] = useState(0);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);
  const [prefillAuthEmail, setPrefillAuthEmail] = useState<string | null>(null);
  const [externalAuthError, setExternalAuthError] = useState<string | null>(null);
  const [googleRedirectChecking, setGoogleRedirectChecking] = useState(true);
  const [emailActionParams, setEmailActionParams] = useState(() =>
    typeof window !== 'undefined'
      ? parseEmailActionParams(window.location.pathname, window.location.search)
      : {
          isVerifyRoute: false,
          isResetPasswordRoute: false,
          mode: null,
          oobCode: null,
          continueUrl: null,
        }
  );

  const authEpochRef = useRef(0);
  const activeUidRef = useRef<string | null>(null);
  const firebaseUidRef = useRef<string | null>(null);
  const broadcastRef = useRef<BroadcastChannel | null>(null);

  const broadcastAuthState = (nextUid: string | null) => {
    try {
      broadcastRef.current?.postMessage({
        type: 'auth-changed',
        uid: nextUid,
        at: Date.now(),
      });
    } catch {
      // Ignore closed/unsupported channel errors
    }
  };

  const applySessionTransition = (
    nextVerifiedUser: StudentUser | null,
    nextFbUid: string | null,
    nextUnverifiedEmail: string | null,
    options?: { broadcast?: boolean }
  ) => {
    const didIdentityChange =
      activeUidRef.current !== (nextVerifiedUser?.uid ?? null) ||
      firebaseUidRef.current !== nextFbUid;
    if (didIdentityChange) {
      authEpochRef.current += 1;
      setAuthEpoch(authEpochRef.current);
      notifyAuthSessionChanged();
    }
    activeUidRef.current = nextVerifiedUser?.uid ?? null;
    firebaseUidRef.current = nextFbUid;
    setFirebaseUid(nextFbUid);
    setUnverifiedEmail(nextUnverifiedEmail);
    setUser(nextVerifiedUser);
    setFirebaseAuthReady(true);

    if (options?.broadcast && didIdentityChange) {
      broadcastAuthState(nextVerifiedUser?.uid ?? null);
    }
  };

  // Clean up any legacy local auth/session storage keys while preserving assignment caches
  useEffect(() => {
    try {
      localStorage.removeItem('sat_users_v1');
      localStorage.removeItem('sat_session_v1');
    } catch {
      // Ignore storage restrictions
    }
  }, []);

  // Scrub sensitive single-use action params (oobCode, apiKey, continueUrl, mode) from URL history
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!emailActionParams.isVerifyRoute && !emailActionParams.isResetPasswordRoute) return;
    const params = new URLSearchParams(window.location.search);
    if (
      params.has('oobCode') ||
      params.has('apiKey') ||
      params.has('continueUrl') ||
      params.has('mode')
    ) {
      const cleanPath = emailActionParams.isResetPasswordRoute
        ? RESET_PASSWORD_PATH
        : VERIFY_EMAIL_PATH;
      window.history.replaceState({}, '', cleanPath);
    }
  }, [emailActionParams.isVerifyRoute, emailActionParams.isResetPasswordRoute]);

  // Process any pending Google redirect result once per session load without duplicate processing
  useEffect(() => {
    let active = true;
    const originEpoch = authEpochRef.current;

    void consumeGoogleRedirectResult()
      .then((outcome) => {
        if (!active || authEpochRef.current !== originEpoch) return;
        if (outcome.status === 'authenticated') {
          setExternalAuthError(null);
          handleAuthenticated(outcome.student);
        } else if (outcome.status === 'unverified') {
          setExternalAuthError(null);
          setUnverifiedEmail(outcome.student.email || null);
        } else if (outcome.status === 'cancelled' || outcome.status === 'error') {
          setExternalAuthError(outcome.message);
        }
      })
      .finally(() => {
        if (active) {
          setGoogleRedirectChecking(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  // Cross-tab auth reconciliation via BroadcastChannel + storage event listener
  // (keeps default Firebase persistence unchanged while immediately isolating stale tabs)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const reconcileWithActiveAuth = (reportedUid?: string | null) => {
      const currentFbUser = auth.currentUser;
      const currentVerifiedUid =
        currentFbUser && currentFbUser.emailVerified ? currentFbUser.uid : null;
      const localActiveUid = activeUidRef.current;

      if (reportedUid !== undefined && isCrossTabUidMismatch(localActiveUid, reportedUid)) {
        // Another tab reported a different auth session; immediately clear stale UI state
        // unless Firebase Auth already reflects the newly verified user here.
        if (currentVerifiedUid !== localActiveUid) {
          applySessionTransition(
            currentFbUser && currentFbUser.emailVerified
              ? buildStudentUser(currentFbUser)
              : null,
            currentFbUser?.uid ?? null,
            currentFbUser && !currentFbUser.emailVerified
              ? currentFbUser.email || null
              : null
          );
          return;
        }
        // Clear local state if another tab signed out or switched away while SDK sync catches up
        applySessionTransition(null, null, null);
        return;
      }

      if (localActiveUid !== currentVerifiedUid) {
        applySessionTransition(
          currentFbUser && currentFbUser.emailVerified
            ? buildStudentUser(currentFbUser)
            : null,
          currentFbUser?.uid ?? null,
          currentFbUser && !currentFbUser.emailVerified
            ? currentFbUser.email || null
            : null
        );
      }
    };

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL_NAME);
        broadcastRef.current = channel;
        channel.onmessage = (event) => {
          const msg = parseCrossTabAuthMessage(event.data);
          if (!msg) return;
          reconcileWithActiveAuth(msg.uid);
        };
      } catch {
        channel = null;
        broadcastRef.current = null;
      }
    }

    const handleStorageEvent = () => {
      reconcileWithActiveAuth();
    };
    window.addEventListener('storage', handleStorageEvent);

    return () => {
      window.removeEventListener('storage', handleStorageEvent);
      if (channel) {
        try {
          channel.close();
        } catch {
          // Ignore close errors
        }
      }
      if (broadcastRef.current === channel) {
        broadcastRef.current = null;
      }
    };
  }, []);

  // Firebase Auth is the single source of truth for session state, refresh, login, logout, and verification
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      if (!fbUser) {
        authEpochRef.current += 1;
        setAuthEpoch(authEpochRef.current);
        notifyAuthSessionChanged();
        const hadUser = activeUidRef.current !== null;
        activeUidRef.current = null;
        firebaseUidRef.current = null;
        setFirebaseUid(null);
        setUser(null);
        setUnverifiedEmail(null);
        setFirebaseAuthReady(true);
        if (hadUser) {
          broadcastAuthState(null);
        }
        return;
      }

      const prevUid = activeUidRef.current;
      if (!fbUser.emailVerified) {
        if (prevUid !== null) {
          authEpochRef.current += 1;
          setAuthEpoch(authEpochRef.current);
          notifyAuthSessionChanged();
          broadcastAuthState(null);
        }
        activeUidRef.current = null;
        firebaseUidRef.current = fbUser.uid;
        setFirebaseUid(fbUser.uid);
        setUser(null);
        setUnverifiedEmail(fbUser.email || null);
        setFirebaseAuthReady(true);
        return;
      }

      const verifiedUser = buildStudentUser(fbUser);
      const didSwitch = prevUid !== verifiedUser.uid;
      if (didSwitch) {
        authEpochRef.current += 1;
        setAuthEpoch(authEpochRef.current);
        notifyAuthSessionChanged();
      }
      activeUidRef.current = verifiedUser.uid;
      firebaseUidRef.current = fbUser.uid;
      setFirebaseUid(fbUser.uid);
      setUnverifiedEmail(null);
      setUser(verifiedUser);
      setFirebaseAuthReady(true);
      if (didSwitch) {
        broadcastAuthState(verifiedUser.uid);
      }

      const ensureUid = verifiedUser.uid;
      const ensureEpoch = authEpochRef.current;
      void ensureUserProfileDoc(verifiedUser).catch(() => {
        if (authEpochRef.current !== ensureEpoch || activeUidRef.current !== ensureUid) {
          return;
        }
        // Offline or transient sync failure is tolerated locally
      });
    });

    return unsubscribe;
  }, []);

  const handleAuthenticated = (authedUser: StudentUser) => {
    // Reject stale async login/verification callbacks if Firebase Auth already moved elsewhere
    const current = auth.currentUser;
    if (current && current.uid !== authedUser.uid) {
      return;
    }
    if (!authedUser.emailVerified) {
      setUnverifiedEmail(authedUser.email || null);
      return;
    }
    if (current && !current.emailVerified) {
      setUnverifiedEmail(current.email || authedUser.email || null);
      return;
    }
    const didSwitch = activeUidRef.current !== authedUser.uid;
    if (didSwitch) {
      authEpochRef.current += 1;
      setAuthEpoch(authEpochRef.current);
      notifyAuthSessionChanged();
    }
    activeUidRef.current = authedUser.uid;
    firebaseUidRef.current = authedUser.uid;
    setUnverifiedEmail(null);
    setFirebaseUid(authedUser.uid);
    setUser(authedUser);
    if (didSwitch) {
      broadcastAuthState(authedUser.uid);
    }
  };

  const handleLogout = async () => {
    const logoutUid = activeUidRef.current;
    // Immediately bump epoch & clear private UI state before awaiting Firebase signOut
    authEpochRef.current += 1;
    const logoutEpoch = authEpochRef.current;
    setAuthEpoch(logoutEpoch);
    notifyAuthSessionChanged();
    activeUidRef.current = null;
    firebaseUidRef.current = null;
    setUser(null);
    setUnverifiedEmail(null);
    setFirebaseUid(null);
    broadcastAuthState(null);
    clearUserLocalStorageOnLogout(logoutUid);

    try {
      await signOutFirebase();
    } catch {
      // Ignore offline signOut errors
    }
  };

  const clearEmailActionRoute = () => {
    if (typeof window !== 'undefined') {
      window.history.replaceState({}, '', '/');
    }
    setEmailActionParams({
      isVerifyRoute: false,
      isResetPasswordRoute: false,
      mode: null,
      oobCode: null,
      continueUrl: null,
    });
  };

  if (!firebaseAuthReady || googleRedirectChecking) {
    return (
      <div className="bg-login-pastel min-h-screen flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 rounded-2xl bg-white/95 px-8 py-6 shadow-[0_20px_50px_rgba(79,82,229,0.12)]">
          <img
            src="/ontime-mascot-logo.svg"
            alt="OnTime logo"
            className="h-12 w-12 object-contain animate-pulse"
          />
          <p className="font-display text-sm font-semibold text-[#111827]">
            Restoring your OnTime session...
          </p>
        </div>
      </div>
    );
  }

  if (emailActionParams.isResetPasswordRoute) {
    return (
      <ResetPasswordPage
        oobCode={emailActionParams.oobCode}
        onBackToSignIn={(prefillEmail) => {
          clearEmailActionRoute();
          setExternalAuthError(null);
          setPrefillAuthEmail(prefillEmail ?? null);
        }}
      />
    );
  }

  if (emailActionParams.isVerifyRoute) {
    return (
      <EmailVerificationPage
        oobCode={emailActionParams.oobCode}
        onContinue={(verifiedStudent, prefillEmail) => {
          clearEmailActionRoute();
          if (verifiedStudent && verifiedStudent.emailVerified) {
            handleAuthenticated(verifiedStudent);
            return;
          }
          if (auth.currentUser && auth.currentUser.emailVerified) {
            handleAuthenticated(buildStudentUser(auth.currentUser));
            return;
          }
          setPrefillAuthEmail(prefillEmail ?? null);
        }}
        onBackToSignIn={(prefillEmail) => {
          clearEmailActionRoute();
          setPrefillAuthEmail(prefillEmail ?? null);
        }}
      />
    );
  }

  if (!user || !user.emailVerified) {
    return (
      <AuthScreen
        unverifiedEmail={unverifiedEmail}
        initialEmail={prefillAuthEmail}
        externalError={externalAuthError}
        onAuthenticated={(authedUser) => {
          setExternalAuthError(null);
          handleAuthenticated(authedUser);
        }}
      />
    );
  }

  return (
    <PlannerProvider
      key={`${user.uid}:${authEpoch}`}
      user={user}
      firebaseAuthReady={firebaseAuthReady}
      firebaseUid={firebaseUid}
    >
      <PlannerWorkspace onLogout={handleLogout} />
    </PlannerProvider>
  );
}
