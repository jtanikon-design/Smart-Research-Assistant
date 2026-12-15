# Smart Research Assistant

Full-stack AI-powered academic RAG workspace built with **React + Vite + Tailwind CSS**, **Express + TypeScript**, **MongoDB**, and **Google Gemini (`@google/genai`)**.

## Features

- **PDF & Text Ingestion:** Page-aware PDF extraction (`unpdf`), overlapping chunking, and automatic structured paper breakdowns (abstract, key findings, methodology, limitations, keywords, BibTeX).
- **Hybrid Retrieval (Vector + BM25):** Combines Gemini `gemini-embedding-2` semantic embeddings (with optional MongoDB Atlas `$vectorSearch`) and BM25 lexical scoring.
- **Grounded Streaming Q&A:** Server-Sent Events (SSE) streaming powered by `gemini-4-hydrogen` with inline `[1]` citations linked to exact page excerpts.
- **Multi-Paper Comparison:** Balanced cross-paper retrieval and synthesis across customizable comparison criteria.
- **MongoDB Persistence & Accounts:** Scoped user workspaces (guest or email/password auth with `scrypt` password hashing) backed by MongoDB collections (`users`, `documents`, `chunks`, `sessions`), with automatic in-memory fallback when MongoDB TCP is unreachable.
- **Exports:** Download complete research threads as Markdown (with references & BibTeX) or export `.bib` files directly.

## Environment Variables

Configure these in `.env` or **Settings > Secrets**:

- `GEMINI_API_KEY` — Server-side Gemini API key
- `MONGODB_URI` — MongoDB Atlas connection string
- `DATABASE_NAME` — Target database name (default: `smart_research_assistant`)
- `MONGODB_VECTOR_INDEX` — Optional Atlas Vector Search index name on the `chunks` collection
- `SECRET_KEY` — Optional HMAC signing secret for auth tokens

## Scripts

- `npm run dev` — Starts full-stack Express + Vite server on `0.0.0.0:3000`
- `npm run build` — Builds Vite client bundle and runs TypeScript checks
- `npm start` — Runs production server (`node server.ts`)
- `npm run lint` — Runs TypeScript static checks (`tsc --noEmit`)
