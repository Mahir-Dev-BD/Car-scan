# KurumaDiag Backend Service (Milestone 1)

Minimal FastAPI + Pydantic + async PostgreSQL architecture scaffold for future diagnostic session synchronization and multi-market vehicle registry endpoints.

## Setup & Run

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

## Endpoints (Milestone 1)

- `GET /api/health` — Returns service readiness, Milestone 1 identifier, and PostgreSQL configuration status.
