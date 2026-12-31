import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Binary,
  Clock,
  FlaskConical,
  FolderArchive,
  Layers,
  Loader2,
  RefreshCw,
  Wrench,
} from 'lucide-react';
import {
  AnimatePresence,
  MotionConfig,
  motion as Motion,
  useReducedMotion,
} from 'motion/react';
import BitPlaneViewer from '../components/BitPlaneViewer';
import samplePlanesImg from '../assets/planes.png';
import ExtractedFilesPanel from '../components/results/ExtractedFilesPanel';
import HexViewerPanel from '../components/results/HexViewerPanel';
import ResultSummaryHeader from '../components/results/ResultSummaryHeader';
import ToolsPanel from '../components/results/ToolsPanel';
import {
  buildDemoSubmission,
  computeOverallVerdict,
  extractSubmissionSummaryMeta,
  normalizeToolResults,
} from '../components/results/resultHelpers';
import '../components/results/resultsDesign.css';
import { usePageTitle } from '../hooks/usePageTitle';
import { ROUTES } from '../lib/routes';

const RESULT_TABS = [
  { id: 'tools', label: 'Tools', icon: Wrench },
  { id: 'bit-planes', label: 'Bit planes', icon: Layers },
  { id: 'hex', label: 'Hex', icon: Binary },
  { id: 'files', label: 'Files', icon: FolderArchive },
];

const LEGACY_TAB_MAP = {
  overview: 'tools',
  findings: 'tools',
  planes: 'bit-planes',
  downloads: 'files',
};

const TERMINAL_STATUSES = new Set(['done', 'completed', 'failed', 'expired']);
const TRANSIENT_HTTP_STATUSES = new Set([408, 429]);
const POLL_INTERVAL_MS = 2000;
const MAX_BACKOFF_MS = 16000;
const MAX_TRANSIENT_RETRIES = 5;

function isTransientHttpStatus(status) {
  return status >= 500 || TRANSIENT_HTTP_STATUSES.has(status);
}

function normalizeTabParam(rawTab) {
  if (!rawTab) return 'tools';
  const mapped = LEGACY_TAB_MAP[rawTab] || rawTab;
  return RESULT_TABS.some((tab) => tab.id === mapped) ? mapped : 'tools';
}

export default function ResultPage() {
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const shouldReduceMotion = useReducedMotion();
  usePageTitle(`Result ${id}`);

  const activeTab = normalizeTabParam(searchParams.get('tab'));
  const demoMode = searchParams.get('demo') === '1';
  const rawScenario = searchParams.get('scenario');
  const demoScenario =
    rawScenario === 'twenty' || rawScenario === 'empty' ? rawScenario : 'standard';

  const [submission, setSubmission] = useState(null);
  const [fetchState, setFetchState] = useState('loading');
  const [errorDetail, setErrorDetail] = useState('');
  const [transientNotice, setTransientNotice] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);

  const tabRefs = useRef([]);
  const prevTabIndexRef = useRef(
    RESULT_TABS.findIndex((tab) => tab.id === activeTab),
  );
  const [slideDirection, setSlideDirection] = useState(1);

  useEffect(() => {
    if (!id || demoMode) return undefined;

    let cancelled = false;
    let pollTimer = null;
    let activeController = null;
    let transientFailures = 0;

    const schedulePoll = (delayMs = POLL_INTERVAL_MS) => {
      if (cancelled) return;
      pollTimer = window.setTimeout(() => {
        if (!cancelled) {
          fetchSubmission(true);
        }
      }, delayMs);
    };

    const handleTransientFailure = (reason) => {
      transientFailures += 1;
      if (transientFailures <= MAX_TRANSIENT_RETRIES) {
        const backoffMs = Math.min(
          POLL_INTERVAL_MS * 2 ** (transientFailures - 1),
          MAX_BACKOFF_MS,
        );
        const seconds = Math.round(backoffMs / 1000);
        setTransientNotice(
          `${reason} Retrying automatically in ${seconds}s (attempt ${transientFailures}/${MAX_TRANSIENT_RETRIES})…`,
        );
        schedulePoll(backoffMs);
        return;
      }
      setTransientNotice('');
      setErrorDetail(`${reason} Automatic retries exhausted.`);
      setFetchState('error');
    };

    async function fetchSubmission(isPoll = false) {
      if (!isPoll) {
        setFetchState('loading');
        setErrorDetail('');
        setTransientNotice('');
      }

      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      try {
        const res = await fetch(`/api/submissions/${encodeURIComponent(id)}`, {
          signal: controller.signal,
        });
        if (cancelled) return;

        if (!res.ok) {
          let detail = `Server returned HTTP ${res.status}.`;
          try {
            const payload = await res.json();
            if (payload?.detail && typeof payload.detail === 'string') {
              detail = payload.detail;
            }
          } catch {
            // Keep default HTTP error message when response is not JSON.
          }

          if (isTransientHttpStatus(res.status)) {
            handleTransientFailure(detail);
            return;
          }

          setSubmission(null);
          setTransientNotice('');
          setErrorDetail(detail);
          setFetchState(res.status === 404 ? 'not_found' : 'error');
          return;
        }

        const data = await res.json();
        if (cancelled) return;

        transientFailures = 0;
        setSubmission(data);
        setErrorDetail('');
        setTransientNotice('');
        setFetchState('loaded');

        if (!TERMINAL_STATUSES.has(data?.status)) {
          schedulePoll(POLL_INTERVAL_MS);
        }
      } catch (err) {
        if (cancelled || err?.name === 'AbortError') return;
        handleTransientFailure(err?.message || 'Temporary network error.');
      }
    }

    fetchSubmission(false);

    return () => {
      cancelled = true;
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
      }
      activeController?.abort();
    };
  }, [id, demoMode, reloadNonce]);

  const effectiveSubmission = useMemo(() => {
    if (demoMode) {
      return buildDemoSubmission(id, demoScenario, samplePlanesImg);
    }
    return submission;
  }, [demoMode, id, demoScenario, submission]);

  const normalizedTools = useMemo(
    () => normalizeToolResults(effectiveSubmission?.results),
    [effectiveSubmission],
  );

  const summaryMeta = useMemo(
    () => extractSubmissionSummaryMeta(effectiveSubmission, id),
    [effectiveSubmission, id],
  );

  const verdict = useMemo(
    () => computeOverallVerdict(effectiveSubmission, normalizedTools),
    [effectiveSubmission, normalizedTools],
  );

  const bitPlanesResult = useMemo(() => {
    const results = effectiveSubmission?.results;
    if (!Array.isArray(results)) return null;
    return results.find((r) => r.tool === 'bitplanes') || null;
  }, [effectiveSubmission]);

  const handleSelectTab = useCallback(
    (tabId) => {
      const nextIndex = RESULT_TABS.findIndex((t) => t.id === tabId);
      if (nextIndex !== -1) {
        setSlideDirection(nextIndex >= prevTabIndexRef.current ? 1 : -1);
        prevTabIndexRef.current = nextIndex;
      }
      const next = new URLSearchParams(searchParams);
      next.set('tab', tabId);
      setSearchParams(next, { replace: true });
      if (nextIndex !== -1) {
        tabRefs.current[nextIndex]?.scrollIntoView?.({
          block: 'nearest',
          inline: 'nearest',
          behavior: shouldReduceMotion ? 'auto' : 'smooth',
        });
      }
    },
    [searchParams, setSearchParams, shouldReduceMotion],
  );

  const handleSetDemoMode = (enabled) => {
    if (enabled) {
      setSubmission(null);
      setErrorDetail('');
      setTransientNotice('');
    }
    const next = new URLSearchParams(searchParams);
    if (enabled) {
      next.set('demo', '1');
    } else {
      next.delete('demo');
      next.delete('scenario');
    }
    setSearchParams(next, { replace: true });
  };

  const handleChangeDemoScenario = (nextScenario) => {
    const next = new URLSearchParams(searchParams);
    next.set('demo', '1');
    if (nextScenario === 'standard') {
      next.delete('scenario');
    } else {
      next.set('scenario', nextScenario);
    }
    setSearchParams(next, { replace: true });
  };

  const handleRetryFetch = () => {
    setReloadNonce((n) => n + 1);
  };

  const handleTabKeyDown = (e, index) => {
    let nextIndex = null;
    if (e.key === 'ArrowRight') {
      nextIndex = (index + 1) % RESULT_TABS.length;
    } else if (e.key === 'ArrowLeft') {
      nextIndex = (index - 1 + RESULT_TABS.length) % RESULT_TABS.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = RESULT_TABS.length - 1;
    }
    if (nextIndex === null) return;
    e.preventDefault();
    handleSelectTab(RESULT_TABS[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };

  // Global number shortcuts 1-4 to switch tabs (disabled inside text inputs)
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      const keyNumber = Number(event.key);
      if (keyNumber >= 1 && keyNumber <= RESULT_TABS.length) {
        const chosen = RESULT_TABS[keyNumber - 1];
        if (chosen) {
          handleSelectTab(chosen.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSelectTab]);

  const isPending =
    !demoMode &&
    fetchState === 'loaded' &&
    (effectiveSubmission?.status === 'queued' || effectiveSubmission?.status === 'running');

  const tabCounts = {
    tools: normalizedTools.length,
    'bit-planes':
      bitPlanesResult?.output?.meta?.planes_generated ||
      (bitPlanesResult?.status === 'ok' || demoMode ? 32 : null),
    hex: null,
    files: verdict.totalFiles,
  };

  const renderBitPlanesContent = () => {
    if (demoMode) {
      return (
        <BitPlaneViewer
          submissionId={id}
          demoMode
          onExitDemo={() => handleSetDemoMode(false)}
        />
      );
    }

    if (effectiveSubmission?.status === 'expired') {
      return (
        <div className="space-y-3 rounded-2xl border border-line bg-paper-raised p-6">
          <div className="flex items-center gap-2 text-ink">
            <Clock className="h-5 w-5 text-gold" aria-hidden="true" />
            <h2 className="font-sans text-base font-semibold">Submission expired</h2>
          </div>
          <p className="text-sm text-ink-muted">
            Artifacts for <span className="font-mono text-ink">{id}</span> are no longer available
            because this submission has expired. Upload the image again to re-run bit-plane
            decomposition.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Link to={ROUTES.UPLOAD} className="btn btn-primary btn-sm">
              Upload new image
            </Link>
            <button
              type="button"
              onClick={() => handleSetDemoMode(true)}
              className="btn btn-outline btn-sm"
            >
              <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
              Open Demo Mode
            </button>
          </div>
        </div>
      );
    }

    if (effectiveSubmission?.status === 'failed' && !bitPlanesResult) {
      return (
        <div
          role="alert"
          className="space-y-3 rounded-2xl border border-crimson/40 bg-paper-raised p-6"
        >
          <div className="flex items-center gap-2 text-ink">
            <AlertTriangle className="h-5 w-5 text-crimson" aria-hidden="true" />
            <h2 className="font-sans text-base font-semibold">Analysis failed</h2>
          </div>
          <p className="text-sm text-ink-muted">
            This submission failed before bit-plane outputs were generated. Try uploading the file
            again.
          </p>
          <Link to={ROUTES.UPLOAD} className="btn btn-primary btn-sm">
            Upload again
          </Link>
        </div>
      );
    }

    if (isPending && !bitPlanesResult) {
      return (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-line bg-paper-raised p-10 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-crimson" aria-hidden="true" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-ink">
              {effectiveSubmission?.status === 'queued'
                ? 'Submission queued for analysis…'
                : 'Generating bit planes and colour remaps…'}
            </p>
            <p className="text-xs text-ink-muted">
              Polling automatically every {POLL_INTERVAL_MS / 1000}s (
              {effectiveSubmission?.completed_tools ?? 0}/{effectiveSubmission?.total_tools ?? 0}{' '}
              tools finished · {effectiveSubmission?.progress ?? 0}%).
            </p>
          </div>
        </div>
      );
    }

    if (!bitPlanesResult) {
      return (
        <div className="space-y-3 rounded-2xl border border-line bg-paper-raised p-6">
          <h2 className="font-sans text-base font-semibold text-ink">No bit-plane output</h2>
          <p className="text-sm text-ink-muted">
            Analysis completed without a <code className="font-mono text-ink">bitplanes</code>{' '}
            result for this submission.
          </p>
        </div>
      );
    }

    if (bitPlanesResult.status !== 'ok') {
      return (
        <div
          role="alert"
          className="space-y-2 rounded-2xl border border-crimson/40 bg-paper-raised p-6"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-crimson" aria-hidden="true" />
            <h2 className="font-sans text-base font-semibold text-ink">
              Bit-plane analyzer {bitPlanesResult.status}
            </h2>
          </div>
          <p className="text-sm text-ink-muted">{bitPlanesResult.summary}</p>
        </div>
      );
    }

    return <BitPlaneViewer toolResult={bitPlanesResult} submissionId={id} />;
  };

  // Loading state before first payload
  if (!demoMode && fetchState === 'loading') {
    return (
      <section className="space-y-6">
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-line bg-paper-raised p-12 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-crimson" aria-hidden="true" />
          <div className="space-y-1">
            <h1 className="font-sans text-xl font-semibold text-ink">Loading analysis results…</h1>
            <p className="text-sm text-ink-muted">
              Fetching submission <span className="font-mono text-ink">{id}</span> from Tartarus.
            </p>
          </div>
        </div>
      </section>
    );
  }

  // Error or 404 state (when not in demoMode)
  if (!demoMode && (fetchState === 'not_found' || fetchState === 'error')) {
    return (
      <section className="space-y-6">
        <div
          role="alert"
          className="space-y-4 rounded-2xl border border-crimson/40 bg-paper-raised p-6 sm:p-8"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-crimson" aria-hidden="true" />
            <div className="space-y-1.5">
              <h1 className="font-sans text-xl font-semibold text-ink sm:text-2xl">
                {fetchState === 'not_found'
                  ? 'Submission not found'
                  : 'Could not load submission results'}
              </h1>
              <p className="max-w-xl text-sm text-ink-muted">
                {errorDetail ||
                  `The backend API could not return results for submission ${id}. You can retry or preview the interface in Demo Mode.`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button type="button" onClick={handleRetryFetch} className="btn btn-primary btn-sm">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
            <button
              type="button"
              onClick={() => handleSetDemoMode(true)}
              className="btn btn-outline btn-sm"
            >
              <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
              Open Demo Mode
            </button>
            <Link to={ROUTES.UPLOAD} className="btn btn-ghost btn-sm">
              New image
            </Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <section className="space-y-6">
        {/* Summary Header & Captured Seal Verdict Banner */}
        <ResultSummaryHeader
          submissionId={id}
          summaryMeta={summaryMeta}
          verdict={verdict}
          demoMode={demoMode}
          demoScenario={demoScenario}
          onChangeDemoScenario={handleChangeDemoScenario}
          onExitDemo={() => handleSetDemoMode(false)}
          onOpenBitPlanes={() => handleSelectTab('bit-planes')}
          isPending={isPending}
        />

        {/* Transient Network Retry Banner */}
        {!demoMode && transientNotice && (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gold/50 bg-paper-raised px-4 py-3 text-xs text-ink"
          >
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-gold" aria-hidden="true" />
              <span>{transientNotice}</span>
            </div>
            <button
              type="button"
              onClick={handleRetryFetch}
              className="btn btn-outline btn-sm h-7 px-2.5"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Retry now
            </button>
          </div>
        )}

        {/* Live Progress Bar while Queued or Running */}
        {isPending && (
          <div
            role="status"
            aria-live="polite"
            className="space-y-2 rounded-xl border border-line bg-paper-raised p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-ink">
                {effectiveSubmission?.status === 'queued'
                  ? 'Queued — waiting for worker…'
                  : 'Analysis in progress — updating automatically'}
              </span>
              <span className="font-mono tabular-nums text-ink-muted">
                {effectiveSubmission?.completed_tools ?? 0}/
                {effectiveSubmission?.total_tools ?? 0} tools ·{' '}
                {effectiveSubmission?.progress ?? 0}%
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-paper-high">
              <div
                className="h-full rounded-full bg-crimson transition-all duration-300"
                style={{ width: `${Math.max(4, effectiveSubmission?.progress ?? 0)}%` }}
              />
            </div>
          </div>
        )}

        {/* Sliding-Panel Tabs (Tools | Bit planes | Hex | Files) */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div
            role="tablist"
            aria-label="Analysis result views"
            className="tartarus-tabs-shell"
          >
            {RESULT_TABS.map((tab, index) => {
              const Icon = tab.icon;
              const isSelected = activeTab === tab.id;
              const count = tabCounts[tab.id];
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[index] = el;
                  }}
                  id={`result-tab-${tab.id}`}
                  role="tab"
                  type="button"
                  aria-selected={isSelected}
                  aria-controls={`result-panel-${tab.id}`}
                  tabIndex={isSelected ? 0 : -1}
                  onClick={() => handleSelectTab(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, index)}
                  className="tartarus-tab-btn"
                >
                  {isSelected && (
                    <Motion.span
                      layoutId="result-tab-indicator"
                      transition={
                        shouldReduceMotion
                          ? { duration: 0 }
                          : { type: 'spring', stiffness: 420, damping: 34 }
                      }
                      className="tartarus-tab-indicator"
                      aria-hidden="true"
                    />
                  )}
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{tab.label}</span>
                  {count !== null && count !== undefined && (
                    <span
                      className={`font-mono text-xs tabular-nums ${
                        isSelected ? 'text-crimson' : 'text-ink-muted'
                      }`}
                    >
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <span className="hidden items-center gap-1.5 text-xs text-ink-muted md:inline-flex">
            <span>Switch views</span>
            {[1, 2, 3, 4].map((num) => (
              <kbd
                key={num}
                className="rounded border border-line bg-paper-high px-1.5 py-0.5 font-mono text-[11px] text-ink"
              >
                {num}
              </kbd>
            ))}
          </span>
        </div>

        {/* Active Sliding Panel Content */}
        <AnimatePresence mode="wait" initial={false}>
          <Motion.div
            key={activeTab}
            id={`result-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`result-tab-${activeTab}`}
            initial={
              shouldReduceMotion ? false : { opacity: 0, x: slideDirection * 18 }
            }
            animate={{ opacity: 1, x: 0 }}
            exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, x: -slideDirection * 18 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.22, ease: [0.16, 1, 0.3, 1] }}
          >
            {activeTab === 'tools' && (
              <ToolsPanel
                key={`${id}-${demoScenario}`}
                submissionId={id}
                normalizedTools={normalizedTools}
                counts={verdict.counts}
                isPending={isPending}
                submissionStatus={effectiveSubmission?.status}
                fetchState={fetchState}
                errorDetail={errorDetail}
                demoMode={demoMode}
                onNavigateTab={handleSelectTab}
              />
            )}

            {activeTab === 'bit-planes' && renderBitPlanesContent()}

            {activeTab === 'hex' && (
              <HexViewerPanel
                normalizedTools={normalizedTools}
                onNavigateTab={handleSelectTab}
              />
            )}

            {activeTab === 'files' && (
              <ExtractedFilesPanel
                submissionId={id}
                normalizedTools={normalizedTools}
                demoMode={demoMode}
              />
            )}
          </Motion.div>
        </AnimatePresence>
      </section>
    </MotionConfig>
  );
}
