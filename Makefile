# Vitae developer / operator helpers.
# `make` with no target prints help.

.DEFAULT_GOAL := help
COMPOSE_DEV := docker compose --profile dev
COMPOSE_PROD := sudo docker compose -f /opt/vitae/docker-compose.prod.yml
BACKUP_DIR := backups

# A machine with rootless Podman and no usable Docker socket: compose, the image
# check and the tests' throwaway PostgreSQL use Podman's socket, which speaks the same
# API. A DOCKER_HOST that is already set, or a usable Docker socket, is left alone.
ifeq ($(origin DOCKER_HOST),undefined)
ifneq ($(shell test -w /var/run/docker.sock && echo yes),yes)
PODMAN_SOCKET := $(or $(XDG_RUNTIME_DIR),/run/user/$(shell id -u))/podman/podman.sock
ifneq ($(wildcard $(PODMAN_SOCKET)),)
export DOCKER_HOST := unix://$(PODMAN_SOCKET)
endif
endif
endif

.PHONY: help
help:
	@echo "Vitae targets:"
	@echo ""
	@echo "  Local development:"
	@echo "    make up         — start the dev stack"
	@echo "    make down       — stop the dev stack"
	@echo "    make rebuild    — rebuild images and restart"
	@echo "    make test       — run the API test suite"
	@echo "    make check      — everything a pull request must pass (needs Docker for integration tests)"
	@echo "    make check-image — build the API image and start it with no network"
	@echo "    make tidy       — stop and remove this repo's dev containers and network (keeps volumes and data)"
	@echo ""
	@echo "  Operations (run on the VPS unless noted):"
	@echo "    make logs              — tail prod logs"
	@echo "    make shell             — shell into the prod API container"
	@echo "    make migrate           — run alembic upgrade head against prod"
	@echo "    make create-user EMAIL=foo@bar.com  — create a prod user account"
	@echo "    make backup            — pg_dump + uploads tar to ./backups/"

# --- Local dev ---

.PHONY: up
up:
	$(COMPOSE_DEV) up -d --build

.PHONY: down
down:
	$(COMPOSE_DEV) down

.PHONY: rebuild
rebuild:
	$(COMPOSE_DEV) build --no-cache
	$(COMPOSE_DEV) up -d

.PHONY: test
test:
	cd src-api && .venv/bin/python -m pytest -q

# Everything a pull request must pass: API tests (unit + integration, which
# start a throwaway PostgreSQL through testcontainers, so Docker must be running),
# then the generator's tests (every theme page rendered) and the type-check of the page
# renderer, then UI lint, type-check and tests. The renderer of a site's page is built
# first: the API's tests draw with it. Stops at the first failure.
.PHONY: check
check:
	cd src-generator && npm run build:view
	cd src-api && .venv/bin/python -m pytest -q
	cd src-generator && npm test
	cd src-generator && npx tsc --noEmit -p edit-view/tsconfig.json
	cd src-ui && npm run lint
	cd src-ui && npx tsc --noEmit
	cd src-ui && npm test

# Build the production image and start the API and worker from it with no network.
# Not part of `check`: it needs the network to build and takes minutes without a
# warm cache. The deploy workflow runs the same script before it pushes the image.
.PHONY: check-image
check-image:
	src-api/docker/check_image.sh

# Stop and remove the dev containers and network of THIS checkout's compose
# project (default project name = directory name). No `-v`: volumes, and with
# them the dev database and uploads, are kept. Nothing outside the project is touched.
.PHONY: tidy
tidy:
	$(COMPOSE_DEV) down --remove-orphans
	$(COMPOSE_DEV) ps -a

# --- Prod ops (VPS) ---

.PHONY: logs
logs:
	$(COMPOSE_PROD) logs -f --tail=200

.PHONY: shell
shell:
	$(COMPOSE_PROD) exec vitae-api /bin/bash

.PHONY: migrate
migrate:
	$(COMPOSE_PROD) exec vitae-api uv run alembic upgrade head

.PHONY: create-user
create-user:
	@if [ -z "$(EMAIL)" ]; then echo "Usage: make create-user EMAIL=foo@bar.com"; exit 64; fi
	$(COMPOSE_PROD) exec vitae-api uv run python -m app.scripts.create_user $(EMAIL)

.PHONY: backup
backup:
	@mkdir -p $(BACKUP_DIR)
	@TS=$$(date +%Y%m%d-%H%M%S); \
	echo "Backing up to $(BACKUP_DIR)/vitae-$$TS.{sql.gz,uploads.tar.gz}"; \
	$(COMPOSE_PROD) exec -T vitae-postgres pg_dump -U vitae vitae | gzip > $(BACKUP_DIR)/vitae-$$TS.sql.gz; \
	$(COMPOSE_PROD) run --rm -v vitae-uploads:/source:ro -v $$(pwd)/$(BACKUP_DIR):/dest alpine tar -czf /dest/vitae-$$TS.uploads.tar.gz -C /source .; \
	echo "Done."
