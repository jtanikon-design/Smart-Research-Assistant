
import os
from pathlib import Path

from dotenv import load_dotenv

# Project root directory
BASE_DIR = Path(__file__).resolve().parent

# Load environment variables
load_dotenv(BASE_DIR / ".env")


class Config:
    # Flask settings
    SECRET_KEY = os.getenv("SECRET_KEY")
    DEBUG = os.getenv("FLASK_DEBUG", "False").lower() == "true"

    # MongoDB Atlas settings
    MONGODB_URI = os.getenv("MONGODB_URI")
    DATABASE_NAME = os.getenv(
        "DATABASE_NAME",
        "smart_research_assistant"
    )

    # Gemini API
    GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")

    # ChromaDB
    CHROMA_PERSIST_DIRECTORY = os.getenv(
        "CHROMA_PERSIST_DIRECTORY",
        str(BASE_DIR / "chroma_db")
    )

    # Document uploads
    UPLOAD_FOLDER = os.getenv(
        "UPLOAD_FOLDER",
        str(BASE_DIR / "uploads")
    )

    MAX_CONTENT_LENGTH = int(
        os.getenv("MAX_CONTENT_LENGTH", 52428800)
    )
