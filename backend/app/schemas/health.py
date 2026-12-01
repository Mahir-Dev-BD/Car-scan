from datetime import datetime, timezone
from pydantic import BaseModel


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    milestone: str
    database_configured: bool
    database_dialect: str
    timestamp: datetime

    @classmethod
    def build(cls, service: str, version: str, database_url: str) -> "HealthResponse":
        dialect = database_url.split("://", 1)[0] if "://" in database_url else "unknown"
        return cls(
            status="ok",
            service=service,
            version=version,
            milestone="milestone-1-simulated",
            database_configured=bool(database_url),
            database_dialect=dialect,
            timestamp=datetime.now(timezone.utc),
        )
