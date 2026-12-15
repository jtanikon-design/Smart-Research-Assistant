export type RetrievalMode = 'hybrid' | 'semantic' | 'keyword';

export type ResearchTaskMode = 'search' | 'summarize' | 'citation' | 'report';

export type DocumentStatus = 'indexed' | 'processing' | 'failed';

export interface PaperSummary {
  abstract: string;
  keyFindings: string[];
  methodology: string;
  limitations: string[];
  keywords: string[];
}

export interface ResearchDocument {
  id: string;
  userId: string;
  filename: string;
  title: string;
  authors: string[];
  year: string;
  pageCount: number;
  wordCount: number;
  chunkCount: number;
  status: DocumentStatus;
  summary: PaperSummary;
  bibtex: string;
  createdAt: string;
}

export interface DocumentChunk {
  id: string;
  documentId: string;
  userId: string;
  documentTitle: string;
  filename: string;
  pageNumber: number;
  chunkIndex: number;
  text: string;
  embedding: number[];
}

export interface RetrievedCitation {
  citationIndex: number;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  filename: string;
  pageNumber: number;
  snippet: string;
  score: number;
  semanticScore: number;
  keywordScore: number;
}

export interface RetrievalMetadata {
  mode: RetrievalMode;
  latencyMs: number;
  searchedChunks: number;
  usedAtlasVectorSearch: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: RetrievedCitation[];
  retrieval?: RetrievalMetadata;
  createdAt: string;
}

export interface ResearchSession {
  id: string;
  userId: string;
  title: string;
  documentIds: string[];
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  isGuest: boolean;
}

export interface SystemStatusResponse {
  status: string;
  message: string;
  database: {
    provider: 'mongodb';
    name: string;
    status: 'connected' | 'not_configured' | 'disconnected';
    activeBackend: 'mongodb' | 'memory-fallback';
  };
}
