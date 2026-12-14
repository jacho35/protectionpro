FROM python:3.12-slim

WORKDIR /app

# Install dependencies
COPY backend/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir --upgrade pip==26.3.1 \
    && python -m pip install --no-cache-dir -r requirements.txt \
    && python -m pip check

# Headless Chromium for the MCP tools' app runner (backend/automation.py). Shared path so
# the unprivileged app user can launch it. Build with --build-arg WITH_BROWSER=0 to leave
# it out (the app_run / app_eval / app_export tools then report it's not installed).
ARG WITH_BROWSER=1
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN if [ "$WITH_BROWSER" = "1" ]; then python -m playwright install --with-deps --only-shell chromium; \
    fi

# Copy backend code
COPY backend/ ./backend/

# Copy frontend for static serving
COPY frontend/ ./frontend/

# Create data directory for SQLite, and the unprivileged user the server runs as
RUN useradd --system --uid 10001 --create-home --home-dir /home/app app && mkdir -p /data && chown app:app /data
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENV PYTHONUNBUFFERED=1

EXPOSE 8000

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000"]
