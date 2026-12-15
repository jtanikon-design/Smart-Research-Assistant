import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  BookOpen,
  ChevronDown,
  ClipboardList,
  Columns2,
  Download,
  FileSearch,
  FileText,
  History,
  Home,
  Library,
  LogOut,
  Menu,
  Paperclip,
  Plus,
  Quote,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import { AuthModal } from './components/AuthModal.tsx';
import { CitationVaultView } from './components/CitationVaultView.tsx';
import { CompareView } from './components/CompareView.tsx';
import { LibraryView } from './components/LibraryView.tsx';
import { MarkdownRenderer } from './components/MarkdownRenderer.tsx';
import { BrandMark, ResearchOrb } from './components/ResearchOrb.tsx';
import { SourceInspector } from './components/SourceInspector.tsx';
import { UploadModal } from './components/UploadModal.tsx';
import {
  createSession,
  deleteDocument,
  deleteSession,
  downloadTextFile,
  exportSessionMarkdown,
  fetchDocuments,
  fetchSessions,
  initGuestSession,
  streamChatMessage,
} from './lib/api.ts';
import type {
  AuthUser,
  ChatMessage,
  ResearchDocument,
  ResearchSession,
  ResearchTaskMode,
  RetrievalMetadata,
  RetrievalMode,
  RetrievedCitation,
} from './shared/types.ts';

type WorkspaceView = 'explore' | 'library' | 'compare' | 'citations';

interface TaskTabConfig {
  id: ResearchTaskMode;
  label: string;
  placeholder: string;
}

const TASK_TABS: TaskTabConfig[] = [
  {
    id: 'search',
    label: 'Paper Search',
    placeholder: 'Curious? Ask and dive into scholarly insights across your papers...',
  },
  {
    id: 'summarize',
    label: 'Summarization',
    placeholder: 'Which paper, section, or methodology would you like summarized?',
  },
  {
    id: 'citation',
    label: 'Citation Generator',
    placeholder: 'Request APA, IEEE, or BibTeX citations and exact quoted evidence...',
  },
  {
    id: 'report',
    label: 'Research Report',
    placeholder: 'Describe the research synthesis or literature report to generate...',
  },
];

interface StarterSuggestion {
  mode: ResearchTaskMode;
  lead: string;
  body: string;
  prompt: string;
  icon: 'summary' | 'citation' | 'report';
}

const STARTER_CARDS: StarterSuggestion[] = [
  {
    mode: 'summarize',
    lead: 'Summarize the methodology',
    body: 'used across your indexed papers, including datasets and evaluation setups',
    prompt:
      'Summarize the methodology, datasets, and evaluation benchmarks used across my uploaded papers.',
    icon: 'summary',
  },
  {
    mode: 'citation',
    lead: 'Generate APA & BibTeX citations',
    body: 'for key empirical findings along with exact page-numbered quotes',
    prompt:
      'Generate APA 7th and BibTeX citations for the key empirical findings in my uploaded papers with exact page references.',
    icon: 'citation',
  },
  {
    mode: 'report',
    lead: 'Write a research report',
    body: 'synthesizing core contributions, agreements, and open limitations',
    prompt:
      'Produce a structured research report synthesizing the main contributions, results, and open limitations across my uploaded papers.',
    icon: 'report',
  },
];

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good Morning';
  if (hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}

export default function App() {
  const [activeView, setActiveView] = useState<WorkspaceView>('explore');
  const [taskMode, setTaskMode] = useState<ResearchTaskMode>('search');
  const [retrievalMode, setRetrievalMode] = useState<RetrievalMode>('hybrid');

  const [user, setUser] = useState<AuthUser | null>(null);
  const [documents, setDocuments] = useState<ResearchDocument[]>([]);
  const [sessions, setSessions] = useState<ResearchSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [scopedDocIds, setScopedDocIds] = useState<string[]>([]);

  const [isInitializing, setIsInitializing] = useState(true);
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [isHistoryDrawerOpen, setIsHistoryDrawerOpen] = useState(false);
  const [isScopePopoverOpen, setIsScopePopoverOpen] = useState(false);
  const [isRetrievalPopoverOpen, setIsRetrievalPopoverOpen] = useState(false);
  const [isSourcesOpen, setIsSourcesOpen] = useState(false);
  const [historySearch, setHistorySearch] = useState('');

  const [questionInput, setQuestionInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamingQuestion, setStreamingQuestion] = useState<string | null>(null);
  const [streamingCitations, setStreamingCitations] = useState<RetrievedCitation[]>([]);
  const [streamingRetrieval, setStreamingRetrieval] = useState<RetrievalMetadata | undefined>();
  const [chatError, setChatError] = useState<string | null>(null);

  const [inspectedMessageId, setInspectedMessageId] = useState<string | null>(null);
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const loadWorkspaceData = async () => {
    const [docs, sess] = await Promise.all([fetchDocuments(), fetchSessions()]);
    setDocuments(docs);
    setSessions(sess);
    setActiveSessionId((prev) => (prev && sess.some((s) => s.id === prev) ? prev : null));
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const guest = await initGuestSession();
        if (!active) return;
        setUser(guest.user);
        await loadWorkspaceData();
      } catch (err) {
        console.error('Workspace bootstrap failed:', err);
      } finally {
        if (active) setIsInitializing(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  const displayedMessages = useMemo(
    () => activeSession?.messages ?? [],
    [activeSession]
  );

  const isInConversation =
    activeView === 'explore' && (displayedMessages.length > 0 || Boolean(streamingQuestion));

  const inspectorData = useMemo(() => {
    if (isStreaming && streamingCitations.length > 0) {
      return { citations: streamingCitations, retrieval: streamingRetrieval };
    }
    if (inspectedMessageId) {
      const found = displayedMessages.find((m) => m.id === inspectedMessageId);
      if (found?.citations) {
        return { citations: found.citations, retrieval: found.retrieval };
      }
    }
    for (let i = displayedMessages.length - 1; i >= 0; i--) {
      const msg = displayedMessages[i];
      if (msg.role === 'assistant' && msg.citations && msg.citations.length > 0) {
        return { citations: msg.citations, retrieval: msg.retrieval };
      }
    }
    return { citations: [] as RetrievedCitation[], retrieval: undefined };
  }, [isStreaming, streamingCitations, streamingRetrieval, inspectedMessageId, displayedMessages]);

  const filteredSessions = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => s.title.toLowerCase().includes(q));
  }, [sessions, historySearch]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [displayedMessages.length, streamingContent, streamingQuestion]);

  const handleToggleScopedDoc = (id: string) => {
    setScopedDocIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleDocumentUploaded = (doc: ResearchDocument) => {
    setDocuments((prev) => [doc, ...prev]);
    setChatError(null);
  };

  const handleDeleteDocument = async (id: string) => {
    await deleteDocument(id);
    setDocuments((prev) => prev.filter((d) => d.id !== id));
    setScopedDocIds((prev) => prev.filter((item) => item !== id));
  };

  const handleStartFreshCanvas = () => {
    setActiveSessionId(null);
    setInspectedMessageId(null);
    setActiveCitationIndex(null);
    setIsSourcesOpen(false);
    setChatError(null);
    setActiveView('explore');
    setIsHistoryDrawerOpen(false);
  };

  const handleCreateExplicitSession = async () => {
    const created = await createSession(scopedDocIds);
    setSessions((prev) => [created, ...prev]);
    setActiveSessionId(created.id);
    setInspectedMessageId(null);
    setActiveCitationIndex(null);
    setActiveView('explore');
    setIsHistoryDrawerOpen(false);
  };

  const handleDeleteSession = async (id: string) => {
    await deleteSession(id);
    setSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== id);
      if (activeSessionId === id) {
        setActiveSessionId(null);
      }
      return remaining;
    });
  };

  const handleExportCurrentSession = async () => {
    if (!activeSession) return;
    try {
      const { markdown, filename } = await exportSessionMarkdown(activeSession.id);
      downloadTextFile(filename, markdown);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Failed to export session.');
    }
  };

  const handleSignOut = async () => {
    const guest = await initGuestSession();
    setUser(guest.user);
    setScopedDocIds([]);
    setActiveSessionId(null);
    setInspectedMessageId(null);
    setActiveCitationIndex(null);
    await loadWorkspaceData();
  };

  const handleAuthenticated = async (authedUser: AuthUser) => {
    setUser(authedUser);
    await loadWorkspaceData();
  };

  const sendQuestion = async (rawQuestion: string, overrideMode?: ResearchTaskMode) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || isStreaming) return;

    if (documents.length === 0) {
      setChatError('Upload at least one paper first so answers can be grounded with citations.');
      setIsUploadOpen(true);
      return;
    }

    const activeMode = overrideMode ?? taskMode;
    if (overrideMode) setTaskMode(overrideMode);

    setChatError(null);
    setQuestionInput('');
    setIsScopePopoverOpen(false);
    setIsRetrievalPopoverOpen(false);
    setIsStreaming(true);
    setStreamingQuestion(trimmed);
    setStreamingContent('');
    setStreamingCitations([]);
    setStreamingRetrieval(undefined);
    setActiveCitationIndex(null);

    const effectiveDocIds = scopedDocIds.length > 0 ? scopedDocIds : documents.map((d) => d.id);

    try {
      await streamChatMessage({
        question: trimmed,
        sessionId: activeSession?.id,
        documentIds: effectiveDocIds,
        mode: retrievalMode,
        taskMode: activeMode,
        onSources: (data) => {
          setStreamingCitations(data.citations);
          setStreamingRetrieval(data.retrieval);
        },
        onDelta: (delta) => {
          setStreamingContent((prev) => prev + delta);
        },
        onDone: ({ session, assistantMessage }) => {
          if (session) {
            setSessions((prev) => {
              const exists = prev.some((s) => s.id === session.id);
              if (exists) {
                return [session, ...prev.filter((s) => s.id !== session.id)];
              }
              return [session, ...prev];
            });
            setActiveSessionId(session.id);
          }
          if (assistantMessage) {
            setInspectedMessageId(assistantMessage.id);
          }
        },
        onError: (message) => {
          setChatError(message);
        },
      });
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Failed to stream answer.');
    } finally {
      setIsStreaming(false);
      setStreamingQuestion(null);
      setStreamingContent('');
      setStreamingCitations([]);
      setStreamingRetrieval(undefined);
    }
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendQuestion(questionInput);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendQuestion(questionInput);
    }
  };

  const handleSelectCitation = (messageId: string | null, citationIndex: number) => {
    if (messageId) setInspectedMessageId(messageId);
    setActiveCitationIndex(citationIndex);
    setIsSourcesOpen(true);
  };

  const activeTabConfig = TASK_TABS.find((t) => t.id === taskMode) ?? TASK_TABS[0];

  const greetingName = user?.isGuest ? 'Researcher' : user?.name?.split(' ')[0] || 'Researcher';

  const userInitials = user?.isGuest
    ? null
    : (user?.name || user?.email || 'R')
        .split(/\s+/)
        .map((w) => w[0]?.toUpperCase())
        .slice(0, 2)
        .join('');

  const scopeSummaryLabel =
    documents.length === 0
      ? 'No papers yet'
      : scopedDocIds.length > 0
        ? `${scopedDocIds.length} of ${documents.length} papers`
        : `All ${documents.length} ${documents.length === 1 ? 'paper' : 'papers'}`;

  const renderCommandComposer = (compact: boolean) => (
    <div className="w-full relative">
      {/* Attached Folder-Style Mode Tabs */}
      {!compact && (
        <div
          className="flex items-end overflow-x-auto no-scrollbar px-1"
          role="tablist"
          aria-label="Research mode"
        >
          {TASK_TABS.map((tab, idx) => {
            const isActive = taskMode === tab.id;
            const Icon =
              tab.id === 'search'
                ? FileSearch
                : tab.id === 'summarize'
                  ? FileText
                  : tab.id === 'citation'
                    ? Quote
                    : ClipboardList;

            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setTaskMode(tab.id)}
                className={`relative flex items-center gap-2 px-4 py-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer border border-b-0 rounded-t-2xl ${
                  idx > 0 ? '-ml-px' : ''
                } ${
                  isActive
                    ? 'bg-white text-[#111318] border-slate-200/90 z-10 pb-3 -mb-px'
                    : 'bg-slate-50/80 text-slate-500 border-slate-200/70 hover:text-[#111318] hover:bg-white/70'
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isActive ? 'text-[#E5482E]' : 'text-slate-400'
                  }`}
                />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Main Elevated Composer Card */}
      <form
        onSubmit={handleFormSubmit}
        className={`bg-white border border-slate-200/90 shadow-[0_8px_30px_rgba(17,19,24,0.045)] transition-colors focus-within:border-slate-300 ${
          compact ? 'rounded-2xl p-3' : 'rounded-2xl rounded-tl-none p-4 sm:p-5'
        }`}
      >
        {compact && (
          <div className="flex items-center gap-1 pb-2.5 mb-2 border-b border-slate-100 overflow-x-auto">
            {TASK_TABS.map((tab) => {
              const isActive = taskMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setTaskMode(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'bg-[#FFF3F0] text-[#C8371E]'
                      : 'text-slate-500 hover:text-[#111318] hover:bg-slate-50'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}

        <textarea
          rows={compact ? 2 : 3}
          value={questionInput}
          onChange={(e) => setQuestionInput(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isStreaming}
          placeholder={activeTabConfig.placeholder}
          className="w-full text-[15px] leading-relaxed text-[#111318] placeholder:text-slate-400 bg-transparent focus:outline-none resize-none"
        />

        {/* Composer Action Footer */}
        <div className="flex items-center justify-between gap-2 pt-2.5 mt-1">
          <div className="flex items-center gap-2 flex-wrap">
            {/* Attach / Upload PDF */}
            <button
              type="button"
              onClick={() => setIsUploadOpen(true)}
              title="Upload PDF, TXT, or paste paper text"
              className="w-8 h-8 inline-flex items-center justify-center text-slate-500 hover:text-[#111318] bg-white border border-slate-200 hover:border-slate-300 rounded-full transition-colors cursor-pointer shrink-0"
            >
              <Paperclip className="w-3.5 h-3.5" />
            </button>

            {/* Retrieval Mode Selector */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setIsRetrievalPopoverOpen((v) => !v);
                  setIsScopePopoverOpen(false);
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#111318] bg-white border border-slate-200 hover:border-slate-300 rounded-full transition-colors whitespace-nowrap cursor-pointer"
              >
                <span className="w-2 h-2 rounded-full bg-[#E5482E]" aria-hidden="true" />
                <span className="capitalize">{retrievalMode}</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {isRetrievalPopoverOpen && (
                <div className="absolute left-0 bottom-10 z-30 w-56 bg-white border border-slate-200 rounded-2xl shadow-lg p-1.5">
                  {(
                    [
                      {
                        id: 'hybrid',
                        title: 'Hybrid',
                        desc: 'Gemini embeddings + BM25',
                      },
                      {
                        id: 'semantic',
                        title: 'Semantic',
                        desc: 'Vector similarity only',
                      },
                      {
                        id: 'keyword',
                        title: 'Keyword',
                        desc: 'Exact BM25 term matching',
                      },
                    ] as { id: RetrievalMode; title: string; desc: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setRetrievalMode(opt.id);
                        setIsRetrievalPopoverOpen(false);
                      }}
                      className={`w-full text-left px-3 py-2 rounded-xl transition-colors cursor-pointer ${
                        retrievalMode === opt.id
                          ? 'bg-[#FFF5F2] text-[#111318]'
                          : 'hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <p className="text-xs font-semibold">{opt.title}</p>
                      <p className="text-[11px] text-slate-500">{opt.desc}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Paper Scope Selector */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  if (documents.length === 0) {
                    setIsUploadOpen(true);
                    return;
                  }
                  setIsScopePopoverOpen((v) => !v);
                  setIsRetrievalPopoverOpen(false);
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-600 hover:text-[#111318] bg-white border border-slate-200 hover:border-slate-300 rounded-full transition-colors whitespace-nowrap cursor-pointer"
              >
                <SlidersHorizontal className="w-3 h-3 text-slate-400" />
                <span>{scopeSummaryLabel}</span>
              </button>

              {isScopePopoverOpen && documents.length > 0 && (
                <div className="absolute left-0 bottom-10 z-30 w-72 bg-white border border-slate-200 rounded-2xl shadow-lg p-3 space-y-2">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-semibold text-[#111318]">Paper Scope</span>
                    {scopedDocIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setScopedDocIds([])}
                        className="text-xs font-medium text-[#E5482E] hover:underline cursor-pointer"
                      >
                        Reset to all
                      </button>
                    )}
                  </div>
                  <div className="max-h-52 overflow-y-auto space-y-1">
                    {documents.map((doc) => {
                      const checked = scopedDocIds.includes(doc.id);
                      return (
                        <label
                          key={doc.id}
                          className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-50 cursor-pointer text-xs text-slate-700"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => handleToggleScopedDoc(doc.id)}
                            className="w-3.5 h-3.5 accent-[#E5482E] rounded cursor-pointer shrink-0"
                          />
                          <span className="truncate" title={doc.title}>
                            {doc.title}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Solid Obsidian Circular Send Button */}
          <button
            type="submit"
            disabled={isStreaming || !questionInput.trim()}
            aria-label="Send research query"
            className="w-9 h-9 inline-flex items-center justify-center text-white bg-[#111318] hover:bg-slate-800 rounded-full transition-colors shrink-0 cursor-pointer disabled:opacity-35"
          >
            <ArrowUp className="w-4 h-4" />
          </button>
        </div>
      </form>
    </div>
  );

  const navItems: {
    id: WorkspaceView;
    label: string;
    icon: typeof Home;
    count?: number;
  }[] = [
    { id: 'explore', label: 'Explore', icon: Home },
    { id: 'library', label: 'Library', icon: Library, count: documents.length },
    { id: 'compare', label: 'Compare', icon: Columns2 },
    { id: 'citations', label: 'Citations', icon: Quote },
  ];

  const viewTitle =
    activeView === 'explore'
      ? activeSession?.title || 'Research Studio'
      : activeView === 'library'
        ? 'Paper Library'
        : activeView === 'compare'
          ? 'Compare Papers'
          : 'Citation Vault';

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-dot-grid text-[#111318]">
      {/* Slim Left Icon Rail (Desktop) */}
      <aside className="hidden md:flex flex-col items-center justify-between w-[68px] bg-white/95 border-r border-slate-200/80 py-4 shrink-0 z-20">
        <div className="flex flex-col items-center gap-5">
          <button
            type="button"
            onClick={handleStartFreshCanvas}
            title="New Research Session"
            className="p-1.5 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <BrandMark className="w-7 h-7" />
          </button>

          <nav className="flex flex-col items-center gap-2" aria-label="Workspace navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  aria-label={item.label}
                  onClick={() => {
                    if (item.id === 'explore' && activeView === 'explore') {
                      handleStartFreshCanvas();
                    } else {
                      setActiveView(item.id);
                    }
                  }}
                  className={`relative w-10 h-10 inline-flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#FFF3F0] text-[#E5482E]'
                      : 'text-slate-400 hover:text-[#111318] hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" />
                  {typeof item.count === 'number' && item.count > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 text-[10px] font-mono font-medium text-slate-600 bg-white border border-slate-200 rounded-full min-w-[16px] h-4 px-1 inline-flex items-center justify-center tabular-nums">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}

            <div className="w-6 h-px bg-slate-200 my-1" />

            <button
              type="button"
              title="Research History"
              aria-label="Research History"
              onClick={() => setIsHistoryDrawerOpen((v) => !v)}
              className={`w-10 h-10 inline-flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                isHistoryDrawerOpen
                  ? 'bg-[#111318] text-white'
                  : 'text-slate-400 hover:text-[#111318] hover:bg-slate-100'
              }`}
            >
              <History className="w-[18px] h-[18px]" />
            </button>

            <button
              type="button"
              title="Upload Paper"
              aria-label="Upload Paper"
              onClick={() => setIsUploadOpen(true)}
              className="w-10 h-10 inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-[#111318] hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <Plus className="w-[18px] h-[18px]" />
            </button>
          </nav>
        </div>

        {/* Bottom Account Avatar */}
        <div className="flex flex-col items-center gap-2">
          {user?.isGuest ? (
            <button
              type="button"
              onClick={() => setIsAuthOpen(true)}
              title="Sign in or create account"
              aria-label="Sign in"
              className="w-9 h-9 rounded-full bg-[#111318] text-white inline-flex items-center justify-center hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <User className="w-4 h-4" />
            </button>
          ) : (
            <>
              <div
                title={`${user?.name} (${user?.email})`}
                className="w-9 h-9 rounded-full bg-[#111318] text-white text-xs font-semibold inline-flex items-center justify-center"
              >
                {userInitials}
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                title="Sign out"
                aria-label="Sign out"
                className="w-8 h-8 rounded-lg text-slate-400 hover:text-[#111318] hover:bg-slate-100 inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </aside>

      {/* Slide-Over History & Workspace Drawer */}
      {isHistoryDrawerOpen && (
        <div className="fixed inset-0 z-40 flex md:left-[68px]">
          <div className="w-80 max-w-[85vw] h-full bg-white border-r border-slate-200 shadow-xl flex flex-col">
            <div className="flex items-center justify-between px-5 h-14 border-b border-slate-200/80 shrink-0">
              <h2 className="text-sm font-semibold text-[#111318]">Research History</h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleCreateExplicitSession}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#E5482E] hover:bg-[#FFF3F0] rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  New
                </button>
                <button
                  type="button"
                  onClick={() => setIsHistoryDrawerOpen(false)}
                  aria-label="Close history"
                  className="p-1.5 text-slate-400 hover:text-[#111318] rounded-lg cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Mobile Nav Links inside Drawer */}
            <div className="grid grid-cols-2 gap-1.5 p-3 border-b border-slate-200/80 md:hidden">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveView(item.id);
                      setIsHistoryDrawerOpen(false);
                    }}
                    className={`flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-xl cursor-pointer ${
                      activeView === item.id
                        ? 'bg-[#FFF3F0] text-[#E5482E]'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="p-3 border-b border-slate-100">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Search saved sessions..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#111318]"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 px-2 py-2">
              {filteredSessions.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-10">
                  No saved research sessions yet.
                </p>
              ) : (
                filteredSessions.map((session) => {
                  const isActive = activeSession?.id === session.id && activeView === 'explore';
                  const lastMsg = session.messages[session.messages.length - 1];
                  return (
                    <div
                      key={session.id}
                      className={`group flex items-start justify-between gap-2 p-3 rounded-xl transition-colors ${
                        isActive ? 'bg-[#FFF5F2]' : 'hover:bg-slate-50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveSessionId(session.id);
                          setInspectedMessageId(null);
                          setActiveCitationIndex(null);
                          setActiveView('explore');
                          setIsHistoryDrawerOpen(false);
                        }}
                        className="flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <p className="text-xs font-semibold text-[#111318] truncate">
                          {session.title}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {lastMsg
                            ? lastMsg.content.slice(0, 72)
                            : 'Empty session'}
                        </p>
                        <p className="text-[10px] font-mono text-slate-400 tabular-nums mt-1">
                          {Math.floor(session.messages.length / 2)} exchanges
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSession(session.id)}
                        aria-label="Delete session"
                        className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-red-600 transition-opacity cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            <div className="px-4 py-3 border-t border-slate-200/80 flex items-center justify-between text-xs bg-slate-50/70">
              <span className="text-slate-600 truncate">
                {user?.isGuest ? 'Guest Workspace' : user?.email}
              </span>
              <button
                type="button"
                onClick={() => {
                  setIsHistoryDrawerOpen(false);
                  if (user?.isGuest) {
                    setIsAuthOpen(true);
                  } else {
                    void handleSignOut();
                  }
                }}
                className="font-medium text-[#111318] hover:text-[#E5482E] whitespace-nowrap cursor-pointer"
              >
                {user?.isGuest ? 'Sign In' : 'Sign Out'}
              </button>
            </div>
          </div>
          <div
            className="flex-1 bg-[#111318]/20"
            onClick={() => setIsHistoryDrawerOpen(false)}
          />
        </div>
      )}

      {/* Main Canvas Area */}
      <div className="flex-1 min-w-0 flex flex-col h-full">
        {/* Contextual Top Bar — Shown on Sub-Views, Active Conversations, or Mobile */}
        {(activeView !== 'explore' || isInConversation) ? (
          <header className="h-14 px-5 lg:px-6 bg-white/90 backdrop-blur-xs border-b border-slate-200/80 flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setIsHistoryDrawerOpen(true)}
                aria-label="Open menu"
                className="p-1.5 text-slate-600 hover:text-[#111318] rounded-lg md:hidden cursor-pointer"
              >
                <Menu className="w-5 h-5" />
              </button>
              <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm min-w-0">
                <button
                  type="button"
                  onClick={handleStartFreshCanvas}
                  className="text-slate-400 hover:text-[#111318] transition-colors whitespace-nowrap cursor-pointer"
                >
                  Smart Research
                </button>
                <span className="text-slate-300" aria-hidden="true">
                  /
                </span>
                <span className="font-semibold text-[#111318] truncate">{viewTitle}</span>
              </nav>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isInConversation && inspectorData.citations.length > 0 && (
                <button
                  type="button"
                  onClick={() => setIsSourcesOpen((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl border transition-colors whitespace-nowrap cursor-pointer ${
                    isSourcesOpen
                      ? 'bg-[#FFF3F0] border-[#F8C8BC] text-[#C8371E]'
                      : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  Sources ({inspectorData.citations.length})
                </button>
              )}
              {isInConversation && activeSession && activeSession.messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportCurrentSession}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export
                </button>
              )}
              <button
                type="button"
                onClick={isInConversation ? handleStartFreshCanvas : () => setIsUploadOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isInConversation ? (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    New Session
                  </>
                ) : (
                  <>
                    <Upload className="w-3.5 h-3.5" />
                    Upload Paper
                  </>
                )}
              </button>
            </div>
          </header>
        ) : (
          /* Minimal Mobile Top Bar on Home Canvas */
          <header className="h-14 px-4 flex items-center justify-between md:hidden shrink-0">
            <button
              type="button"
              onClick={() => setIsHistoryDrawerOpen(true)}
              aria-label="Open menu"
              className="p-2 text-slate-600 hover:text-[#111318] rounded-xl cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setIsUploadOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#111318] rounded-xl whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload
            </button>
          </header>
        )}

        {/* View Content */}
        {activeView === 'library' ? (
          <LibraryView
            documents={documents}
            isLoading={isInitializing}
            onOpenUpload={() => setIsUploadOpen(true)}
            onDeleteDocument={handleDeleteDocument}
            onAskAboutDocument={(docId) => {
              setScopedDocIds([docId]);
              setActiveSessionId(null);
              setActiveView('explore');
            }}
          />
        ) : activeView === 'compare' ? (
          <CompareView documents={documents} onOpenUpload={() => setIsUploadOpen(true)} />
        ) : activeView === 'citations' ? (
          <CitationVaultView documents={documents} onOpenUpload={() => setIsUploadOpen(true)} />
        ) : !isInConversation ? (
          /* Home / Centered Scholarly Command Canvas (Inspired by Reference 1) */
          <main className="flex-1 overflow-y-auto px-5 sm:px-8 py-8 flex flex-col items-center justify-center">
            <div className="w-full max-w-[780px] space-y-6">
              {/* Brand Wordmark & Time-Aware Greeting */}
              <div className="space-y-2.5 px-1">
                <div className="inline-flex items-center gap-2">
                  <BrandMark className="w-5 h-5" />
                  <span className="text-sm font-bold tracking-tight text-[#111318]">
                    Smart Research
                  </span>
                </div>
                <h1 className="text-2xl sm:text-[32px] font-semibold text-[#111318] tracking-tight leading-[1.22] [text-wrap:balance]">
                  {getTimeGreeting()}, {greetingName}
                  <br />
                  <span className="text-[#111318]/90">What are we exploring today?</span>
                </h1>
              </div>

              {/* Signature Tabbed Command Box */}
              {renderCommandComposer(false)}

              {chatError && (
                <div className="p-3.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">
                  {chatError}
                </div>
              )}

              <p className="text-center text-xs text-slate-400">
                Grounded strictly in your uploaded papers · Double-check critical claims against
                cited page excerpts
              </p>

              {/* 3 Editorial Starter Cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 pt-2">
                {STARTER_CARDS.map((card) => {
                  const Icon =
                    card.icon === 'summary'
                      ? FileText
                      : card.icon === 'citation'
                        ? Quote
                        : ClipboardList;
                  return (
                    <button
                      key={card.lead}
                      type="button"
                      onClick={() => void sendQuestion(card.prompt, card.mode)}
                      className="text-left bg-white border border-slate-200/90 hover:border-slate-300 hover:shadow-[0_4px_16px_rgba(17,19,24,0.05)] rounded-2xl p-4 transition-all cursor-pointer flex flex-col gap-2.5"
                    >
                      <Icon className="w-4 h-4 text-[#E5482E]" />
                      <p className="text-xs leading-relaxed text-slate-500">
                        <strong className="font-semibold text-[#111318]">{card.lead}</strong>{' '}
                        {card.body}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Subtle Library Callout when 0 papers indexed */}
              {!isInitializing && documents.length === 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-white/90 border border-slate-200/80 rounded-2xl">
                  <div className="text-xs text-slate-600">
                    <span className="font-semibold text-[#111318]">Start your library:</span>{' '}
                    Upload a PDF research paper or paste text to enable vector + BM25 search.
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsUploadOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Upload First Paper
                  </button>
                </div>
              )}
            </div>
          </main>
        ) : (
          /* Active Conversation + Collapsible Source Evidence Inspector */
          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-w-0 flex flex-col">
              <div className="flex-1 overflow-y-auto px-5 sm:px-8 py-6">
                <div className="max-w-3xl mx-auto space-y-6">
                  {displayedMessages.map((msg: ChatMessage) => (
                    <div key={msg.id}>
                      {msg.role === 'user' ? (
                        <div className="flex justify-end">
                          <div className="max-w-[80%] px-4 py-3 text-[15px] leading-relaxed text-white bg-[#161920] rounded-2xl rounded-tr-sm shadow-xs">
                            {msg.content}
                          </div>
                        </div>
                      ) : (
                        <article className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 space-y-3 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pb-2.5 border-b border-slate-100">
                            <span className="inline-flex items-center gap-2 font-semibold text-[#111318]">
                              <BrandMark className="w-4 h-4" />
                              Grounded Answer
                            </span>
                            {msg.retrieval && (
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectedMessageId(msg.id);
                                  setActiveCitationIndex(null);
                                  setIsSourcesOpen(true);
                                }}
                                className="font-mono tabular-nums text-slate-500 hover:text-[#E5482E] transition-colors cursor-pointer"
                              >
                                {msg.citations?.length ?? 0} sources · {msg.retrieval.mode} ·{' '}
                                {msg.retrieval.latencyMs}ms
                              </button>
                            )}
                          </div>

                          <MarkdownRenderer
                            content={msg.content}
                            citations={msg.citations}
                            activeCitationIndex={
                              inspectedMessageId === msg.id ? activeCitationIndex : null
                            }
                            onSelectCitation={(num) => handleSelectCitation(msg.id, num)}
                          />
                        </article>
                      )}
                    </div>
                  ))}

                  {streamingQuestion && (
                    <div className="space-y-5">
                      <div className="flex justify-end">
                        <div className="max-w-[80%] px-4 py-3 text-[15px] leading-relaxed text-white bg-[#161920] rounded-2xl rounded-tr-sm">
                          {streamingQuestion}
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 space-y-4 shadow-[0_2px_12px_rgba(17,19,24,0.03)]">
                        <div className="flex items-center gap-3 text-xs text-slate-500">
                          <ResearchOrb size="sm" />
                          <span className="font-medium text-[#111318]">
                            {streamingContent
                              ? 'Streaming grounded synthesis...'
                              : 'Retrieving relevant passages across your library...'}
                          </span>
                          {streamingRetrieval && (
                            <span className="font-mono tabular-nums">
                              · {streamingCitations.length} sources · {streamingRetrieval.latencyMs}
                              ms
                            </span>
                          )}
                        </div>
                        {streamingContent && (
                          <MarkdownRenderer
                            content={streamingContent}
                            citations={streamingCitations}
                            activeCitationIndex={activeCitationIndex}
                            onSelectCitation={(num) => handleSelectCitation(null, num)}
                          />
                        )}
                      </div>
                    </div>
                  )}

                  {chatError && (
                    <div className="p-3.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">
                      {chatError}
                    </div>
                  )}

                  <div ref={messagesEndRef} />
                </div>
              </div>

              {/* Pinned Bottom Compact Command Box */}
              <div className="px-5 sm:px-8 py-4 bg-gradient-to-t from-[#FCFCFD] via-[#FCFCFD] to-transparent shrink-0">
                <div className="max-w-3xl mx-auto">{renderCommandComposer(true)}</div>
              </div>
            </div>

            {/* Collapsible Source Inspector (Desktop Inline / Mobile Drawer) */}
            {isSourcesOpen && (
              <>
                <div className="hidden lg:block w-[360px] xl:w-[400px] shrink-0 h-full">
                  <SourceInspector
                    citations={inspectorData.citations}
                    retrieval={inspectorData.retrieval}
                    activeCitationIndex={activeCitationIndex}
                    onSelectCitation={setActiveCitationIndex}
                    onClose={() => setIsSourcesOpen(false)}
                  />
                </div>
                <div className="fixed inset-0 z-40 flex justify-end lg:hidden">
                  <div
                    className="flex-1 bg-[#111318]/30"
                    onClick={() => setIsSourcesOpen(false)}
                  />
                  <div className="w-[340px] max-w-[90vw] h-full shadow-xl">
                    <SourceInspector
                      citations={inspectorData.citations}
                      retrieval={inspectorData.retrieval}
                      activeCitationIndex={activeCitationIndex}
                      onSelectCitation={setActiveCitationIndex}
                      onClose={() => setIsSourcesOpen(false)}
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Modals */}
      <UploadModal
        isOpen={isUploadOpen}
        onClose={() => setIsUploadOpen(false)}
        onUploaded={handleDocumentUploaded}
      />

      <AuthModal
        isOpen={isAuthOpen}
        onClose={() => setIsAuthOpen(false)}
        onAuthenticated={handleAuthenticated}
      />
    </div>
  );
}
