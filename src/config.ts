import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const BASE_DIR = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(BASE_DIR, '.env') });

export interface AppConfig {
  port: number;
  host: string;
  secretKey: string | undefined;
  debug: boolean;
  mongodbUri: string | undefined;
  databaseName: string;
  geminiApiKey: string | undefined;
  chromaPersistDirectory: string;
  uploadFolder: string;
  maxContentLength: number;
}

export const config: AppConfig = {
  port: Number(process.env.PORT) || 3000,
  host: '0.0.0.0',
  secretKey: process.env.SECRET_KEY,
  debug: (process.env.NODE_ENV || 'development') !== 'production',
  mongodbUri: process.env.MONGODB_URI,
  databaseName: process.env.DATABASE_NAME || 'smart_research_assistant',
  geminiApiKey: process.env.GEMINI_API_KEY,
  chromaPersistDirectory:
    process.env.CHROMA_PERSIST_DIRECTORY || path.join(BASE_DIR, 'chroma_db'),
  uploadFolder: process.env.UPLOAD_FOLDER || path.join(BASE_DIR, 'uploads'),
  maxContentLength: Number(process.env.MAX_CONTENT_LENGTH) || 52428800,
};
