import { useRef, useState, type DragEvent, type FormEvent } from 'react';
import { FileText, Upload, X } from 'lucide-react';
import { ingestDocumentText, uploadDocumentFile } from '../lib/api.ts';
import type { ResearchDocument } from '../shared/types.ts';
import { ResearchOrb } from './ResearchOrb.tsx';

interface UploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUploaded: (doc: ResearchDocument) => void;
}

export function UploadModal({ isOpen, onClose, onUploaded }: UploadModalProps) {
  const [mode, setMode] = useState<'file' | 'text'>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const resetAndClose = () => {
    if (isSubmitting) return;
    setSelectedFile(null);
    setTitle('');
    setContent('');
    setError(null);
    onClose();
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      setSelectedFile(file);
      setError(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'file') {
      if (!selectedFile) {
        setError('Select a PDF, TXT, or Markdown file to upload.');
        return;
      }
      setIsSubmitting(true);
      try {
        const doc = await uploadDocumentFile(selectedFile);
        onUploaded(doc);
        setSelectedFile(null);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to upload document.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (content.trim().length < 60) {
      setError('Paste at least 60 characters of paper text to index.');
      return;
    }

    setIsSubmitting(true);
    try {
      const doc = await ingestDocumentText({
        title: title.trim(),
        content: content.trim(),
      });
      onUploaded(doc);
      setTitle('');
      setContent('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to index text.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#111318]/45 sm:px-4 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div className="w-full max-w-xl max-h-[92dvh] flex flex-col bg-white border border-slate-200 rounded-t-3xl sm:rounded-2xl shadow-xl overflow-hidden pb-safe">
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-200/80 shrink-0">
          <h2 id="upload-modal-title" className="text-base font-semibold text-[#111318]">
            Add Research Paper
          </h2>
          <button
            type="button"
            onClick={resetAndClose}
            disabled={isSubmitting}
            aria-label="Close dialog"
            className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center text-slate-500 hover:text-[#111318] rounded-lg transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-5 overflow-y-auto">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
            <button
              type="button"
              onClick={() => {
                setMode('file');
                setError(null);
              }}
              className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'file'
                  ? 'bg-white text-[#111318] shadow-xs'
                  : 'text-slate-600 hover:text-[#111318]'
              }`}
            >
              Upload PDF or Text File
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('text');
                setError(null);
              }}
              className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'text'
                  ? 'bg-white text-[#111318] shadow-xs'
                  : 'text-slate-600 hover:text-[#111318]'
              }`}
            >
              Paste Research Text
            </button>
          </div>

          {mode === 'file' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`border border-dashed rounded-2xl p-8 text-center transition-colors cursor-pointer ${
                isDragging
                  ? 'border-[#E5482E] bg-[#FFF5F2]'
                  : 'border-slate-300 bg-[#FAFBFD] hover:border-slate-400'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.txt,.md"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  setSelectedFile(file);
                  setError(null);
                }}
              />
              {selectedFile ? (
                <div className="space-y-1.5">
                  <FileText className="w-7 h-7 text-[#E5482E] mx-auto" />
                  <p className="text-sm font-medium text-[#111318] truncate max-w-md mx-auto">
                    {selectedFile.name}
                  </p>
                  <p className="text-xs font-mono text-slate-500 tabular-nums">
                    {(selectedFile.size / 1024).toFixed(1)} KB · Click to replace
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Upload className="w-7 h-7 text-slate-400 mx-auto" />
                  <p className="text-sm font-medium text-[#111318]">
                    Drop a PDF, TXT, or Markdown paper here, or click to browse
                  </p>
                  <p className="text-xs text-slate-500">
                    Up to 20 MB · Extracts page numbers, embeddings, structured summary, and BibTeX
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="paper-title-input"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Paper Title (optional — auto-extracted if blank)
                </label>
                <input
                  id="paper-title-input"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Retrieval-Augmented Generation for Knowledge-Intensive NLP"
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#111318]"
                />
              </div>
              <div>
                <label
                  htmlFor="paper-content-input"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Research Paper Content
                </label>
                <textarea
                  id="paper-content-input"
                  rows={8}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Paste the paper abstract, methodology, findings, or full text..."
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#111318] resize-y"
                />
                <p className="mt-1 text-xs font-mono text-slate-500 tabular-nums">
                  {content.length.toLocaleString()} characters
                </p>
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl">
              {error}
            </div>
          )}

          {isSubmitting && (
            <div className="flex items-center gap-3 p-3.5 text-xs text-slate-700 bg-[#FAFBFD] border border-slate-200 rounded-xl">
              <ResearchOrb size="sm" />
              <span>
                Extracting pages, generating vector embeddings, and building structured paper
                summary...
              </span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={resetAndClose}
              disabled={isSubmitting}
              className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-[#111318] rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-2 text-sm font-medium text-white bg-[#111318] hover:bg-slate-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? 'Indexing Paper...' : 'Index Paper'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
