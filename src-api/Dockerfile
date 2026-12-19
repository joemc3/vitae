# syntax=docker/dockerfile:1
#
# Vitae API + worker image.
# Used by both `vitae-api` (uvicorn) and `vitae-worker` (arq) — command differs in compose.
# Contains Python deps for the API and Node + the Next.js generator for site generation.
#
# Build context: repo root.
#   docker build -f src-api/Dockerfile -t vitae-api .

FROM python:3.13-slim

# System deps:
#   - nodejs 20 (for the Next.js generator the worker shells out to)
#   - WeasyPrint runtime libs (Cairo, Pango, GDK, JPEG)
#   - utilities used by the entrypoint
RUN apt-get update && apt-get install -y --no-install-recommends \
        curl ca-certificates gnupg \
        libcairo2 libpango-1.0-0 libpangoft2-1.0-0 libgdk-pixbuf-2.0-0 \
        libjpeg62-turbo libxml2 libffi8 shared-mime-info fonts-dejavu \
    && curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && apt-get purge -y --auto-remove curl gnupg \
    && rm -rf /var/lib/apt/lists/*

# Pinned uv version for reproducible builds
COPY --from=ghcr.io/astral-sh/uv:0.11.14 /uv /usr/local/bin/uv

WORKDIR /app

# Python deps (cached when pyproject.toml + uv.lock don't change)
COPY src-api/pyproject.toml src-api/uv.lock ./
RUN uv sync --frozen --no-dev
# The container runs what was installed above and fetches nothing when it starts.
# Without this, each `uv run` (the compose commands, the migration in app/main.py,
# the Makefile's `exec` targets) first installs the dev group left out here, from
# the package index, so a new container could not start without it. Set on the image
# rather than on each command so that an older image or compose file still works.
ENV UV_NO_SYNC=1

# Generator deps (cached when package.json + package-lock.json don't change).
# All of them, devDependencies included: the worker runs `next build` for every site,
# and that build needs tailwindcss, postcss, autoprefixer and typescript. With
# --omit=dev every generation failed with "Cannot find module 'tailwindcss'".
COPY src-generator/package.json src-generator/package-lock.json* ./generator/
RUN cd generator && npm ci

# Application code
COPY src-api/app/ app/
COPY src-api/migrations/ migrations/
COPY src-api/alembic.ini ./

# Generator code (full tree, on top of the already-installed node_modules).
# Its unit tests are dropped: `next build` type-checks the whole tree, and a test-only
# type error must not stop site generation in production.
COPY src-generator/ generator/
RUN rm -rf generator/__tests__ generator/vitest.config.ts

# The page of a site in the admin app is drawn by the themes themselves, bundled into
# edit-view/dist (render.mjs and site.css), which the API runs with `node`. Built here, after
# the code is in and before the layers that change on every release, since it needs no network
# and a container fetches nothing when it starts.
RUN cd generator && npm run build:view

# LiteLLM's model table (each model's output limit among it). LiteLLM would download
# it at every start; the copy inside the locked package lacks current models, and for
# a model it does not know LiteLLM asks Anthropic for 4096 tokens of output at most.
# So the build takes the current table, puts it in the package's place and switches
# the download off. A Claude model newer than the image's table gets that low default until
# the next build. A failed download or an unusable table fails the build. ADD fetches
# the address on every build, so a changed table is not hidden by the layer cache; it
# comes last so that a change rebuilds nothing else. Where and when the table was
# taken: /app/model-table.json.
ARG MODEL_TABLE_URL=https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json
ADD ${MODEL_TABLE_URL} /tmp/model_table.json
COPY src-api/docker/install_model_table.py /tmp/
RUN PYTHONDONTWRITEBYTECODE=1 /app/.venv/bin/python /tmp/install_model_table.py /tmp/model_table.json "${MODEL_TABLE_URL}" \
    && rm /tmp/model_table.json /tmp/install_model_table.py
ENV LITELLM_LOCAL_MODEL_COST_MAP=True

EXPOSE 8000

# Default command is uvicorn; the worker service overrides this in compose
CMD ["uv", "run", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
