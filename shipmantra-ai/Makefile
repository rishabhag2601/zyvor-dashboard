# Shortcuts. Run `make <target>`.
setup:      ## create a virtualenv and install the project with dev tools
	python3 -m venv .venv && . .venv/bin/activate && pip install -e ".[dev]"

test:       ## run the test suite
	. .venv/bin/activate && pytest

run:        ## run the API with auto-reload on http://localhost:8000
	. .venv/bin/activate && uvicorn app.main:app --reload

stack-up:   ## start Postgres, Qdrant and Redis in Docker
	docker compose up -d postgres qdrant redis

stack-down: ## stop the Docker stack (data is kept)
	docker compose down

migrate:    ## apply all database migrations (create/upgrade tables)
	. .venv/bin/activate && alembic upgrade head

seed:       ## create the zyvor, towish and shukham brands
	. .venv/bin/activate && python -m scripts.seed_brands

import:     ## copy orders/shipments from the dashboard: make import DB=../prisma/zyvor.db BRAND=zyvor
	. .venv/bin/activate && python -m scripts.import_sqlite_brands --sqlite $(DB) --brand $(BRAND)

sample:     ## generate 10,000 sample orders per brand (+ shipments, users)
	. .venv/bin/activate && python -m scripts.generate_sample_data

sample-reset: ## remove only the generated sample data
	. .venv/bin/activate && python -m scripts.generate_sample_data --reset

llm-smoke:  ## one real Bedrock call through the gateway (needs the AWS profile)
	. .venv/bin/activate && python -m scripts.llm_smoke

guard-eval: ## run the real input guard (rules + safeguard model) over the labelled cases
	. .venv/bin/activate && python -m scripts.guard_eval

ingest:     ## embed and store the sample docs for every brand (Bedrock)
	. .venv/bin/activate && python -m scripts.ingest_sample_docs

evals:      ## real evals (Bedrock + Qdrant + safeguard), gated; exit 1 on failure
	. .venv/bin/activate && python -m scripts.run_evals

evals-offline: ## offline evals (no AWS): safety + regression floors
	. .venv/bin/activate && python -m scripts.run_evals --offline

play:       ## the browser playground for the support bot: http://localhost:8000/dev/chat
	. .venv/bin/activate && APP_ENV=local uvicorn app.main:app --reload
