import type {
  ArxivPaper,
  AuthUser,
  ChatMessage,
  CorpusAnalysisResult,
  LiteratureMatrixResult,
  ResearchDocument,
  ResearchSession,
  ResearchTaskMode,
  RetrievalMetadata,
  RetrievalMode,
  RetrievedCitation,
  SystemStatusResponse,
} from '../shared/types.ts';

let authToken: string | null = null;
let activeBootstrapPromise: Promise<AuthUser> | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
    ...(extra ?? {}),
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  return headers;
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function fetchHealth(retry = false): Promise<SystemStatusResponse> {
  const res = await fetch(retry ? '/api/health?retry=1' : '/api/health', {
    credentials: 'same-origin',
  });
  const data = (await res.json().catch(() => null)) as SystemStatusResponse | null;
  if (data && data.database) {
    return data;
  }
  throw new Error(`Health check failed (${res.status})`);
}

export async function fetchCurrentUser(): Promise<AuthUser | null> {
  const res = await fetch('/api/auth/me', {
    credentials: 'same-origin',
    headers: authHeaders(),
  });
  if (res.status === 401) {
    return null;
  }
  const data = await parseJsonResponse<{ user: AuthUser }>(res);
  return data.user;
}

export async function initGuestSession(options?: {
  forceNew?: boolean;
}): Promise<{ token?: string; user: AuthUser }> {
  const res = await fetch('/api/auth/guest', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(options?.forceNew ? { forceNew: true } : {}),
  });
  const data = await parseJsonResponse<{ token?: string; user: AuthUser }>(res);
  if (data.token) {
    setAuthToken(data.token);
  }
  return data;
}

export async function bootstrapAuthSession(): Promise<AuthUser> {
  if (!activeBootstrapPromise) {
    activeBootstrapPromise = (async () => {
      const existingUser = await fetchCurrentUser();
      if (existingUser) {
        return existingUser;
      }
      const guest = await initGuestSession();
      return guest.user;
    })().finally(() => {
      activeBootstrapPromise = null;
    });
  }
  return activeBootstrapPromise;
}

export async function logoutAccount(): Promise<void> {
  try {
    const res = await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders(),
    });
    await parseJsonResponse<{ ok: boolean }>(res);
  } finally {
    setAuthToken(null);
  }
}

export async function registerAccount(params: {
  name: string;
  email: string;
  password: string;
}): Promise<{ token: string; user: AuthUser }> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  const data = await parseJsonResponse<{ token: string; user: AuthUser }>(res);
  setAuthToken(data.token);
  return data;
}

export async function loginAccount(params: {
  email: string;
  password: string;
}): Promise<{ token: string; user: AuthUser }> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  const data = await parseJsonResponse<{ token: string; user: AuthUser }>(res);
  setAuthToken(data.token);
  return data;
}

export async function fetchDocuments(): Promise<ResearchDocument[]> {
  const res = await fetch('/api/documents', {
    credentials: 'same-origin',
    headers: authHeaders(),
  });
  const data = await parseJsonResponse<{ documents: ResearchDocument[] }>(res);
  return data.documents;
}

export async function uploadDocumentFile(file: File): Promise<ResearchDocument> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/api/documents/upload', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders(),
    body: form,
  });
  const data = await parseJsonResponse<{ document: ResearchDocument }>(res);
  return data.document;
}

export async function ingestDocumentText(params: {
  title: string;
  content: string;
}): Promise<ResearchDocument> {
  const res = await fetch('/api/documents/text', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  const data = await parseJsonResponse<{ document: ResearchDocument }>(res);
  return data.document;
}

export async function deleteDocument(id: string): Promise<void> {
  const res = await fetch(`/api/documents/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: authHeaders(),
  });
  await parseJsonResponse<{ deleted: boolean }>(res);
}

export async function fetchSessions(): Promise<ResearchSession[]> {
  const res = await fetch('/api/sessions', {
    credentials: 'same-origin',
    headers: authHeaders(),
  });
  const data = await parseJsonResponse<{ sessions: ResearchSession[] }>(res);
  return data.sessions;
}

export async function createSession(documentIds: string[]): Promise<ResearchSession> {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ documentIds }),
  });
  const data = await parseJsonResponse<{ session: ResearchSession }>(res);
  return data.session;
}

export async function deleteSession(id: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: authHeaders(),
  });
  await parseJsonResponse<{ deleted: boolean }>(res);
}

export async function exportSessionMarkdown(
  id: string
): Promise<{ markdown: string; filename: string }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/export`, {
    credentials: 'same-origin',
    headers: authHeaders(),
  });
  return parseJsonResponse<{ markdown: string; filename: string }>(res);
}

async function consumeSseStream(
  res: Response,
  handlers: {
    onEvent: (eventName: string, payload: Record<string, unknown>) => void;
  }
): Promise<void> {
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Stream failed (${res.status})`);
  }
  if (!res.body) {
    throw new Error('Streaming response body is unavailable.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      if (!block.trim()) continue;
      let eventName = 'message';
      const dataLines: string[] = [];

      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }

      if (dataLines.length > 0) {
        const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
        handlers.onEvent(eventName, parsed);
      }
    }
  }
}

export async function streamChatMessage(params: {
  question: string;
  sessionId?: string;
  documentIds: string[];
  mode: RetrievalMode;
  taskMode?: ResearchTaskMode;
  onSources: (data: {
    sessionId: string;
    citations: RetrievedCitation[];
    retrieval: RetrievalMetadata;
  }) => void;
  onDelta: (delta: string) => void;
  onDone: (data: { session: ResearchSession; assistantMessage: ChatMessage }) => void;
  onError: (message: string) => void;
}): Promise<void> {
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      question: params.question,
      sessionId: params.sessionId,
      documentIds: params.documentIds,
      mode: params.mode,
      taskMode: params.taskMode ?? 'search',
    }),
  });

  await consumeSseStream(res, {
    onEvent: (eventName, payload) => {
      if (eventName === 'sources') {
        params.onSources(
          payload as {
            sessionId: string;
            citations: RetrievedCitation[];
            retrieval: RetrievalMetadata;
          }
        );
      } else if (eventName === 'delta') {
        params.onDelta(String(payload.text ?? ''));
      } else if (eventName === 'done') {
        params.onDone(
          payload as { session: ResearchSession; assistantMessage: ChatMessage }
        );
      } else if (eventName === 'error') {
        params.onError(String(payload.error ?? 'Streaming error occurred.'));
      }
    },
  });
}

export async function streamComparison(params: {
  documentIds: string[];
  criteria: string[];
  focusQuestion: string;
  onSources: (data: { citations: RetrievedCitation[]; retrieval: RetrievalMetadata }) => void;
  onDelta: (delta: string) => void;
  onDone: (data: {
    content: string;
    citations: RetrievedCitation[];
    retrieval: RetrievalMetadata;
  }) => void;
  onError: (message: string) => void;
}): Promise<void> {
  const res = await fetch('/api/compare/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      documentIds: params.documentIds,
      criteria: params.criteria,
      focusQuestion: params.focusQuestion,
    }),
  });

  await consumeSseStream(res, {
    onEvent: (eventName, payload) => {
      if (eventName === 'sources') {
        params.onSources(
          payload as { citations: RetrievedCitation[]; retrieval: RetrievalMetadata }
        );
      } else if (eventName === 'delta') {
        params.onDelta(String(payload.text ?? ''));
      } else if (eventName === 'done') {
        params.onDone(
          payload as {
            content: string;
            citations: RetrievedCitation[];
            retrieval: RetrievalMetadata;
          }
        );
      } else if (eventName === 'error') {
        params.onError(String(payload.error ?? 'Comparison failed.'));
      }
    },
  });
}

export async function generateLiteratureMatrix(params: {
  documentIds: string[];
  columns: string[];
}): Promise<LiteratureMatrixResult> {
  const res = await fetch('/api/intelligence/matrix', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  return parseJsonResponse<LiteratureMatrixResult>(res);
}

export async function runCorpusAnalysis(params: {
  documentIds: string[];
  focusTopic?: string;
}): Promise<CorpusAnalysisResult> {
  const res = await fetch('/api/intelligence/analysis', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params),
  });
  return parseJsonResponse<CorpusAnalysisResult>(res);
}

export async function streamReviewOrDraft(params: {
  mode: 'related_work' | 'peer_review';
  documentIds: string[];
  topicOrDraft: string;
  onSources: (data: { citations: RetrievedCitation[]; retrieval: RetrievalMetadata }) => void;
  onDelta: (delta: string) => void;
  onDone: (data: {
    content: string;
    citations: RetrievedCitation[];
    retrieval: RetrievalMetadata;
  }) => void;
  onError: (message: string) => void;
}): Promise<void> {
  const res = await fetch('/api/intelligence/review/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      mode: params.mode,
      documentIds: params.documentIds,
      topicOrDraft: params.topicOrDraft,
    }),
  });

  await consumeSseStream(res, {
    onEvent: (eventName, payload) => {
      if (eventName === 'sources') {
        params.onSources(
          payload as { citations: RetrievedCitation[]; retrieval: RetrievalMetadata }
        );
      } else if (eventName === 'delta') {
        params.onDelta(String(payload.text ?? ''));
      } else if (eventName === 'done') {
        params.onDone(
          payload as {
            content: string;
            citations: RetrievedCitation[];
            retrieval: RetrievalMetadata;
          }
        );
      } else if (eventName === 'error') {
        params.onError(String(payload.error ?? 'Generation failed.'));
      }
    },
  });
}

export async function searchArxiv(query: string): Promise<ArxivPaper[]> {
  const res = await fetch(`/api/discover/arxiv?q=${encodeURIComponent(query)}`, {
    credentials: 'same-origin',
    headers: authHeaders(),
  });
  const data = await parseJsonResponse<{ papers: ArxivPaper[] }>(res);
  return data.papers;
}

export async function importArxivPaper(
  paper: ArxivPaper
): Promise<{ document: ResearchDocument; importedFullPdf: boolean }> {
  const res = await fetch('/api/discover/import', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ paper }),
  });
  return parseJsonResponse<{ document: ResearchDocument; importedFullPdf: boolean }>(res);
}

export function downloadTextFile(filename: string, content: string, mimeType = 'text/markdown') {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
