from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    # Database
    database_url: str = "postgresql+asyncpg://vitae:vitaepass@localhost:5432/vitae"

    # Auth
    jwt_secret: str = "change-me-in-production"
    jwt_algorithm: str = "HS256"
    jwt_expiration_hours: int = 24

    # URLs (for generating shareable links)
    site_url: str = "http://localhost:8080"
    admin_url: str = "http://localhost:5173"

    # CORS
    cors_origins: str = ""

    # Logging
    log_level: str = "info"

    # Encryption
    secret_key: str = "change-me-in-production"

    # Redis (ARQ job queue)
    redis_url: str = "redis://redis:6379"

    # File uploads
    upload_dir: str = "uploads"
    max_upload_size_mb: int = 10

    # Ollama
    ollama_url: str = "http://localhost:11434"

    # Registration gate (prod default: False; dev compose sets to True)
    registration_enabled: bool = False

    # Site generation
    generation_dir: str = "/data/generation"
    output_dir: str = "/data/output"
    generator_script: str = "/app/generator/generate.js"
    generator_dir: str = "/app/generator"
    # Where `npm run build:view` puts render.mjs and site.css (the page of a site in the admin app).
    site_view_dir: str = "/app/generator/edit-view/dist"
    preview_port: int = 3002
    preview_timeout_seconds: int = 300  # 5 minutes of inactivity

    model_config = {"env_prefix": "", "case_sensitive": False}


settings = Settings()
