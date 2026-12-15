import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { BASE_DIR, config } from './src/config.ts';
import {
  closeMongodbConnection,
  connectToMongodb,
  getMongoConnectionState,
  pingMongo,
} from './src/database/mongodb.ts';
import {
  extractBearerUser,
  hashPassword,
  requireAuth,
  signAuthToken,
  verifyPassword,
  type AuthenticatedRequest,
} from './src/server/auth.ts';
import {
  embedTexts,
  extractStructuredPaperSummary,
  streamGroundedAnswer,
  streamPaperComparison,
} from './src/server/gemini.ts';
import {
  buildBibtexEntry,
  buildOverlappingChunks,
  extractPagesFromUpload,
  formatSessionAsMarkdown,
  retrieveRelevantChunks,
  splitRawTextIntoPages,
} from './src/server/rag.ts';
import {
  extractArxivMetadataFallbackText,
  fetchArxivPaperPdfBuffer,
  searchArxivPapers,
} from './src/server/arxiv.ts';
import {
  analyzeCorpusConsensusAndGaps,
  extractMatrixRowForDocument,
  streamRelatedWorkOrReview,
} from './src/server/intelligence.ts';
import {
  appendSessionMessages,
  createUser,
  deleteDocumentAndChunks,
  deleteSession,
  findUserByEmail,
  getActiveStorageBackend,
  getChunksForUser,
  getSessionById,
  listDocuments,
  listSessions,
  migrateGuestWorkspace,
  saveDocumentWithChunks,
  saveSession,
} from './src/server/store.ts';
import type {
  ArxivPaper,
  AuthUser,
  ChatMessage,
  DocumentChunk,
  ResearchDocument,
  ResearchSession,
  ResearchTaskMode,
  RetrievalMode,
} from './src/shared/types.ts';

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.txt', '.md']);
const VALID_RETRIEVAL_MODES = new Set<RetrievalMode>(['hybrid', 'semantic', 'keyword']);
const VALID_TASK_MODES = new Set<ResearchTaskMode>(['search', 'summarize', 'citation', 'report']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      cb(new Error('Only .pdf, .txt, and .md files are supported.'));
      return;
    }
    cb(null, true);
  },
});

function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'research_document.pdf');
  return base.replace(/[^\w.\-\s()]/g, '_').slice(0, 160) || 'research_document.pdf';
}

function parseStringArray(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((item): item is string => typeof item === 'string')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 128);
}

function sendSseEvent(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function formatErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : 'An unexpected error occurred.';
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED')) {
    return 'Gemini API authentication failed. Please verify your GEMINI_API_KEY in Settings > Secrets.';
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return 'Gemini API rate limit or quota exceeded. Please try again shortly or check Settings > Secrets.';
  }
  return raw;
}

async function createApp() {
  const app = express();

  app.use(express.json({ limit: '5mb' }));

  // --- Health ---
  app.get('/api/health', async (_req: Request, res: Response) => {
    const isConnected = await pingMongo();
    const databaseStatus = isConnected ? 'connected' : getMongoConnectionState();

    res.status(200).json({
      status: 'success',
      message: 'Smart Research Assistant API is running',
      database: {
        provider: 'mongodb',
        name: config.databaseName,
        status: databaseStatus,
        activeBackend: getActiveStorageBackend(),
      },
    });
  });

  // --- Auth Routes ---
  app.post('/api/auth/guest', (_req: Request, res: Response) => {
    const guestUser: AuthUser = {
      id: `guest_${crypto.randomUUID()}`,
      email: 'guest@workspace.local',
      name: 'Guest Researcher',
      isGuest: true,
    };
    const token = signAuthToken(guestUser);
    res.status(200).json({ token, user: guestUser });
  });

  app.post('/api/auth/register', async (req: Request, res: Response) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      if (password.length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters long.' });
        return;
      }

      const existing = await findUserByEmail(email);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const userId = `usr_${crypto.randomUUID()}`;
      const displayName = name || email.split('@')[0];
      await createUser({
        id: userId,
        email,
        name: displayName,
        passwordHash: hashPassword(password),
        createdAt: new Date().toISOString(),
      });

      const currentGuest = extractBearerUser(req);
      if (currentGuest?.isGuest) {
        await migrateGuestWorkspace(currentGuest.id, userId);
      }

      const user: AuthUser = { id: userId, email, name: displayName, isGuest: false };
      const token = signAuthToken(user);
      res.status(201).json({ token, user });
    } catch (error) {
      res.status(500).json({ error: formatErrorMessage(error) });
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!email || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }

      const stored = await findUserByEmail(email);
      if (!stored || !verifyPassword(password, stored.passwordHash)) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const currentGuest = extractBearerUser(req);
      if (currentGuest?.isGuest) {
        await migrateGuestWorkspace(currentGuest.id, stored.id);
      }

      const user: AuthUser = {
        id: stored.id,
        email: stored.email,
        name: stored.name,
        isGuest: false,
      };
      const token = signAuthToken(user);
      res.status(200).json({ token, user });
    } catch (error) {
      res.status(500).json({ error: formatErrorMessage(error) });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.status(200).json({ user: req.user });
  });

  // --- Document Routes ---
  app.get('/api/documents', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const docs = await listDocuments(req.user!.id);
      res.status(200).json({ documents: docs });
    } catch (error) {
      res.status(500).json({ error: formatErrorMessage(error) });
    }
  });

  async function ingestDocumentPages(params: {
    userId: string;
    filename: string;
    pages: { pageNumber: number; text: string }[];
    overrideTitle?: string;
  }): Promise<ResearchDocument> {
    const documentId = `doc_${crypto.randomUUID()}`;
    const combinedText = params.pages.map((p) => p.text).join('\n\n');
    const wordCount = combinedText.split(/\s+/).filter(Boolean).length;

    const extracted = await extractStructuredPaperSummary(combinedText, params.filename);
    const title = params.overrideTitle?.trim() || extracted.title;

    const rawChunks = buildOverlappingChunks({
      pages: params.pages,
      documentId,
      userId: params.userId,
      documentTitle: title,
      filename: params.filename,
    });

    const vectors = await embedTexts(rawChunks.map((c) => c.text));
    const chunks: DocumentChunk[] = rawChunks.map((chunk, i) => ({
      ...chunk,
      embedding: vectors[i] ?? [],
    }));

    const bibtex = buildBibtexEntry({
      title,
      authors: extracted.authors,
      year: extracted.year,
      filename: params.filename,
    });

    const doc: ResearchDocument = {
      id: documentId,
      userId: params.userId,
      filename: params.filename,
      title,
      authors: extracted.authors,
      year: extracted.year,
      pageCount: params.pages.length,
      wordCount,
      chunkCount: chunks.length,
      status: 'indexed',
      summary: extracted.summary,
      bibtex,
      createdAt: new Date().toISOString(),
    };

    await saveDocumentWithChunks(doc, chunks);
    return doc;
  }

  app.post(
    '/api/documents/upload',
    requireAuth,
    upload.single('file'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!req.file) {
          res.status(400).json({ error: 'Please attach a PDF, TXT, or Markdown file.' });
          return;
        }
        const safeName = sanitizeFilename(req.file.originalname);
        const pages = await extractPagesFromUpload({
          buffer: req.file.buffer,
          filename: safeName,
          mimeType: req.file.mimetype,
        });

        const doc = await ingestDocumentPages({
          userId: req.user!.id,
          filename: safeName,
          pages,
        });

        res.status(201).json({ document: doc });
      } catch (error) {
        res.status(400).json({ error: formatErrorMessage(error) });
      }
    }
  );

  app.post('/api/documents/text', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';

      if (content.length < 60) {
        res.status(400).json({
          error: 'Please paste at least 60 characters of research text to index.',
        });
        return;
      }
      if (content.length > 400_000) {
        res.status(400).json({ error: 'Pasted text exceeds the 400,000-character limit.' });
        return;
      }

      const safeFilename = sanitizeFilename(
        `${(title || 'research_notes').replace(/\s+/g, '_').toLowerCase()}.txt`
      );
      const pages = splitRawTextIntoPages(content);
      const doc = await ingestDocumentPages({
        userId: req.user!.id,
        filename: safeFilename,
        pages,
        overrideTitle: title || undefined,
      });

      res.status(201).json({ document: doc });
    } catch (error) {
      res.status(400).json({ error: formatErrorMessage(error) });
    }
  });

  app.delete('/api/documents/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id) {
        res.status(400).json({ error: 'Document ID is required.' });
        return;
      }
      const deleted = await deleteDocumentAndChunks(req.user!.id, id);
      if (!deleted) {
        res.status(404).json({ error: 'Document not found.' });
        return;
      }
      res.status(200).json({ deleted: true, id });
    } catch (error) {
      res.status(500).json({ error: formatErrorMessage(error) });
    }
  });

  // --- Session Routes ---
  app.get('/api/sessions', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const sessions = await listSessions(req.user!.id);
      res.status(200).json({ sessions });
    } catch (error) {
      res.status(500).json({ error: formatErrorMessage(error) });
    }
  });

  app.post('/api/sessions', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const title =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim().slice(0, 120)
          : 'New Research Session';
      const documentIds = parseStringArray(req.body?.documentIds);
      const now = new Date().toISOString();

      const session: ResearchSession = {
        id: `ses_${crypto.randomUUID()}`,
        userId: req.user!.id,
        title,
        documentIds,
        messages: [],
        createdAt: now,
        updatedAt: now,
      };
      await saveSession(session);
      res.status(201).json({ session });
    } catch (error) {
      res.status(500).json({ error: formatErrorMessage(error) });
    }
  });

  app.delete('/api/sessions/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = String(req.params.id || '').trim();
      const deleted = await deleteSession(req.user!.id, id);
      if (!deleted) {
        res.status(404).json({ error: 'Session not found.' });
        return;
      }
      res.status(200).json({ deleted: true, id });
    } catch (error) {
      res.status(500).json({ error: formatErrorMessage(error) });
    }
  });

  app.get(
    '/api/sessions/:id/export',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        const session = await getSessionById(req.user!.id, id);
        if (!session) {
          res.status(404).json({ error: 'Session not found.' });
          return;
        }
        const docs = await listDocuments(req.user!.id);
        const markdown = formatSessionAsMarkdown(session, docs);
        res.status(200).json({ markdown, filename: `${session.title.slice(0, 48).replace(/[^\w-]+/g, '_') || 'research_notes'}.md` });
      } catch (error) {
        res.status(500).json({ error: formatErrorMessage(error) });
      }
    }
  );

  // --- Streaming Grounded RAG Chat ---
  app.post('/api/chat/stream', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    const rawSessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
    const documentIds = parseStringArray(req.body?.documentIds);
    const rawMode = typeof req.body?.mode === 'string' ? req.body.mode.trim() : 'hybrid';
    const mode: RetrievalMode = VALID_RETRIEVAL_MODES.has(rawMode as RetrievalMode)
      ? (rawMode as RetrievalMode)
      : 'hybrid';
    const rawTaskMode = typeof req.body?.taskMode === 'string' ? req.body.taskMode.trim() : 'search';
    const taskMode: ResearchTaskMode = VALID_TASK_MODES.has(rawTaskMode as ResearchTaskMode)
      ? (rawTaskMode as ResearchTaskMode)
      : 'search';

    if (!question) {
      res.status(400).json({ error: 'Question cannot be empty.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    try {
      const userId = req.user!.id;
      let session = rawSessionId ? await getSessionById(userId, rawSessionId) : null;
      if (!session) {
        const now = new Date().toISOString();
        session = await saveSession({
          id: `ses_${crypto.randomUUID()}`,
          userId,
          title: question.slice(0, 68),
          documentIds,
          messages: [],
          createdAt: now,
          updatedAt: now,
        });
      }

      const { citations, metadata } = await retrieveRelevantChunks({
        userId,
        query: question,
        documentIds,
        mode,
        topK: taskMode === 'report' ? 8 : 6,
        ensurePerDocument: taskMode === 'report',
      });

      if (citations.length === 0) {
        sendSseEvent(res, 'error', {
          error:
            'No indexed documents found in the selected scope. Upload at least one paper first.',
        });
        res.end();
        return;
      }

      sendSseEvent(res, 'sources', {
        sessionId: session.id,
        citations,
        retrieval: metadata,
      });

      const answer = await streamGroundedAnswer({
        question,
        citations,
        history: session.messages,
        taskMode,
        onDelta: (delta) => {
          sendSseEvent(res, 'delta', { text: delta });
        },
      });

      const now = new Date().toISOString();
      const userMessage: ChatMessage = {
        id: `msg_${crypto.randomUUID()}`,
        role: 'user',
        content: question,
        createdAt: now,
      };
      const assistantMessage: ChatMessage = {
        id: `msg_${crypto.randomUUID()}`,
        role: 'assistant',
        content: answer,
        citations,
        retrieval: metadata,
        createdAt: new Date().toISOString(),
      };

      const updatedSession = await appendSessionMessages(
        userId,
        session.id,
        [userMessage, assistantMessage],
        documentIds,
        question.slice(0, 68)
      );

      sendSseEvent(res, 'done', {
        session: updatedSession,
        assistantMessage,
      });
      res.end();
    } catch (error) {
      sendSseEvent(res, 'error', { error: formatErrorMessage(error) });
      res.end();
    }
  });

  // --- Streaming Multi-Paper Comparison ---
  app.post('/api/compare/stream', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const documentIds = parseStringArray(req.body?.documentIds);
    const criteria = parseStringArray(req.body?.criteria);
    const focusQuestion =
      typeof req.body?.focusQuestion === 'string' ? req.body.focusQuestion.trim() : '';

    if (documentIds.length < 2) {
      res.status(400).json({ error: 'Select at least 2 papers to run a comparison.' });
      return;
    }

    const activeCriteria =
      criteria.length > 0
        ? criteria
        : [
            'Research Objective',
            'Methodology & Architecture',
            'Datasets & Evaluation Metrics',
            'Key Findings',
            'Limitations',
          ];

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    try {
      const userId = req.user!.id;
      const allDocs = await listDocuments(userId);
      const selectedDocs = allDocs.filter((d) => documentIds.includes(d.id));
      if (selectedDocs.length < 2) {
        sendSseEvent(res, 'error', {
          error: 'At least 2 indexed papers must exist in your library to compare.',
        });
        res.end();
        return;
      }

      const comparisonQuery = `${activeCriteria.join(' ')} ${focusQuestion}`.trim();
      const { citations, metadata } = await retrieveRelevantChunks({
        userId,
        query: comparisonQuery,
        documentIds: selectedDocs.map((d) => d.id),
        mode: 'hybrid',
        topK: Math.min(12, selectedDocs.length * 4),
        ensurePerDocument: true,
      });

      sendSseEvent(res, 'sources', { citations, retrieval: metadata });

      const fullComparison = await streamPaperComparison({
        paperTitles: selectedDocs.map((d) => d.title),
        criteria: activeCriteria,
        focusQuestion,
        citations,
        onDelta: (delta) => {
          sendSseEvent(res, 'delta', { text: delta });
        },
      });

      sendSseEvent(res, 'done', { content: fullComparison, citations, retrieval: metadata });
      res.end();
    } catch (error) {
      sendSseEvent(res, 'error', { error: formatErrorMessage(error) });
      res.end();
    }
  });

  // --- Literature Extraction Matrix ---
  app.post(
    '/api/intelligence/matrix',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const documentIds = parseStringArray(req.body?.documentIds);
        const rawColumns = parseStringArray(req.body?.columns);
        const columns =
          rawColumns.length > 0
            ? rawColumns.slice(0, 8)
            : ['Method / Model', 'Dataset', 'Primary Metric', 'Sample / Scale', 'Key Limitation'];

        const userId = req.user!.id;
        const allDocs = await listDocuments(userId);
        const targetDocs =
          documentIds.length > 0
            ? allDocs.filter((d) => documentIds.includes(d.id))
            : allDocs.slice(0, 6);

        if (targetDocs.length === 0) {
          res.status(400).json({ error: 'Upload or select at least 1 paper to extract a matrix.' });
          return;
        }

        const limitedDocs = targetDocs.slice(0, 8);
        const rows = [];
        for (const doc of limitedDocs) {
          const docChunks = await getChunksForUser(userId, [doc.id]);
          const row = await extractMatrixRowForDocument({
            doc,
            chunks: docChunks,
            columns,
          });
          rows.push(row);
        }

        res.status(200).json({
          columns,
          rows,
          generatedAt: new Date().toISOString(),
        });
      } catch (error) {
        res.status(500).json({ error: formatErrorMessage(error) });
      }
    }
  );

  // --- Consensus, Contradiction & Research Gap Detector ---
  app.post(
    '/api/intelligence/analysis',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const documentIds = parseStringArray(req.body?.documentIds);
        const focusTopic =
          typeof req.body?.focusTopic === 'string' ? req.body.focusTopic.trim().slice(0, 240) : '';

        const userId = req.user!.id;
        const allDocs = await listDocuments(userId);
        const targetDocs =
          documentIds.length > 0
            ? allDocs.filter((d) => documentIds.includes(d.id))
            : allDocs.slice(0, 6);

        if (targetDocs.length < 2) {
          res.status(400).json({
            error: 'Select at least 2 indexed papers to detect consensus, contradictions, and gaps.',
          });
          return;
        }

        const analysisQuery =
          focusTopic ||
          'key empirical findings results limitations future work methodology trade-offs disagreements';

        const { citations, metadata } = await retrieveRelevantChunks({
          userId,
          query: analysisQuery,
          documentIds: targetDocs.map((d) => d.id),
          mode: 'hybrid',
          topK: Math.min(14, targetDocs.length * 4),
          ensurePerDocument: true,
        });

        const analysis = await analyzeCorpusConsensusAndGaps({
          docs: targetDocs,
          citations,
          focusTopic: focusTopic || undefined,
        });

        res.status(200).json({
          ...analysis,
          citations,
          retrieval: metadata,
        });
      } catch (error) {
        res.status(500).json({ error: formatErrorMessage(error) });
      }
    }
  );

  // --- Streaming Related Work Drafter & Peer Reviewer ---
  app.post(
    '/api/intelligence/review/stream',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const rawMode = typeof req.body?.mode === 'string' ? req.body.mode.trim() : 'related_work';
      const mode: 'related_work' | 'peer_review' =
        rawMode === 'peer_review' ? 'peer_review' : 'related_work';
      const documentIds = parseStringArray(req.body?.documentIds);
      const topicOrDraft =
        typeof req.body?.topicOrDraft === 'string' ? req.body.topicOrDraft.trim().slice(0, 12000) : '';

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();

      try {
        const userId = req.user!.id;
        const allDocs = await listDocuments(userId);
        const selectedDocs =
          documentIds.length > 0
            ? allDocs.filter((d) => documentIds.includes(d.id))
            : allDocs.slice(0, 6);

        if (selectedDocs.length === 0) {
          sendSseEvent(res, 'error', {
            error: 'Upload at least 1 paper to draft Related Work or run a Peer Review.',
          });
          res.end();
          return;
        }

        const retrievalQuery =
          topicOrDraft.slice(0, 400) ||
          (mode === 'related_work'
            ? 'related work methodology contributions baselines evaluation findings'
            : 'methodology claims experiments baselines limitations results');

        const { citations, metadata } = await retrieveRelevantChunks({
          userId,
          query: retrievalQuery,
          documentIds: selectedDocs.map((d) => d.id),
          mode: 'hybrid',
          topK: Math.min(12, Math.max(6, selectedDocs.length * 3)),
          ensurePerDocument: selectedDocs.length > 1,
        });

        sendSseEvent(res, 'sources', { citations, retrieval: metadata });

        const content = await streamRelatedWorkOrReview({
          mode,
          docs: selectedDocs,
          citations,
          topicOrDraft,
          onDelta: (delta) => sendSseEvent(res, 'delta', { text: delta }),
        });

        sendSseEvent(res, 'done', { content, citations, retrieval: metadata });
        res.end();
      } catch (error) {
        sendSseEvent(res, 'error', { error: formatErrorMessage(error) });
        res.end();
      }
    }
  );

  // --- Live arXiv Paper Discovery & One-Click Import ---
  app.get('/api/discover/arxiv', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (q.length < 2) {
        res.status(400).json({ error: 'Enter at least 2 characters to search arXiv.' });
        return;
      }
      const papers = await searchArxivPapers(q, 8);
      res.status(200).json({ papers });
    } catch (error) {
      res.status(502).json({ error: formatErrorMessage(error) });
    }
  });

  app.post('/api/discover/import', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const raw = req.body?.paper as Partial<ArxivPaper> | undefined;
      const arxivId = typeof raw?.arxivId === 'string' ? raw.arxivId.trim() : '';
      const title = typeof raw?.title === 'string' ? raw.title.trim() : '';
      const summary = typeof raw?.summary === 'string' ? raw.summary.trim() : '';
      const authors = parseStringArray(raw?.authors);
      const year = typeof raw?.year === 'string' ? raw.year.trim().slice(0, 4) : '';
      const published = typeof raw?.published === 'string' ? raw.published.trim() : '';
      const categories = parseStringArray(raw?.categories);

      if (!arxivId || !title) {
        res.status(400).json({ error: 'Valid arXiv paper metadata is required.' });
        return;
      }

      const paper: ArxivPaper = {
        arxivId,
        title,
        authors: authors.length > 0 ? authors : ['Unknown Author'],
        year: year || String(new Date().getFullYear()),
        published,
        summary,
        categories,
        absUrl: `https://arxiv.org/abs/${arxivId}`,
        pdfUrl: `https://arxiv.org/pdf/${arxivId}.pdf`,
      };

      const safeFilename = sanitizeFilename(`arxiv_${arxivId.replace('/', '_')}.pdf`);
      let pages: { pageNumber: number; text: string }[] | null = null;

      // Try full arXiv PDF extraction first; cleanly fall back to full abstract metadata if unavailable
      const pdfBuffer = await fetchArxivPaperPdfBuffer(arxivId);
      if (pdfBuffer) {
        try {
          pages = await extractPagesFromUpload({
            buffer: pdfBuffer,
            filename: safeFilename,
            mimeType: 'application/pdf',
          });
        } catch {
          pages = null;
        }
      }

      if (!pages || pages.length === 0) {
        pages = splitRawTextIntoPages(extractArxivMetadataFallbackText(paper));
      }

      const doc = await ingestDocumentPages({
        userId: req.user!.id,
        filename: safeFilename,
        pages,
        overrideTitle: paper.title,
      });

      res.status(201).json({
        document: doc,
        importedFullPdf: Boolean(pdfBuffer),
      });
    } catch (error) {
      res.status(400).json({ error: formatErrorMessage(error) });
    }
  });

  // --- API Error Middleware ---
  app.use('/api', (err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err.name === 'MulterError') {
      res.status(400).json({ error: `File upload error: ${err.message}` });
      return;
    }
    const isMongoError =
      err.name.startsWith('Mongo') || err.message.includes('MongoDB is not connected');
    if (isMongoError) {
      res.status(503).json({ error: 'Database is currently unavailable.' });
      return;
    }
    res.status(400).json({ error: formatErrorMessage(err) });
  });

  // --- Vite Middleware (Dev) or Static Bundle (Prod) ---
  const distDir = path.join(BASE_DIR, 'dist');
  const isProduction = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (isProduction) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api\/).*/, (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  return app;
}

const app = await createApp();

const server = app.listen(config.port, config.host, () => {
  console.log(`Smart Research Assistant listening on http://${config.host}:${config.port}`);

  connectToMongodb().catch(() => {
    // Error is already sanitized and logged in connectToMongodb()
  });
});

async function shutdown() {
  await closeMongodbConnection().catch(() => {});
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
