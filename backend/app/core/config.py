from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "KurumaDiag API"
    app_version: str = "0.1.0-milestone1"
    app_env: str = "development"
    database_url: str = "postgresql+asyncpg://kurumadiag:kurumadiag@localhost:5432/kurumadiag"
    cors_origins: list[str] = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
