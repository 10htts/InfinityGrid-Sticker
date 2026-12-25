FROM python:3.12-slim

# MALLOC_ARENA_MAX gives memory back after a busy moment.
# The owner door stays at 127.0.0.1, inside the container: publishing port 3001
# alone never opens it. docker-compose.yml opens it to the gate.
ENV PYTHONDONTWRITEBYTECODE=1 \
    MALLOC_ARENA_MAX=2 \
    PYTHONUNBUFFERED=1 \
    PORT=3000 \
    HOST=0.0.0.0 \
    INFINITYGRID_DATA_DIR=/data

WORKDIR /app

RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin appuser \
    && install -d -o appuser -g appuser -m 0700 /data
# No VOLUME: mount one at /data to keep community items and synced devices. A
# named volume takes its owner from the folder above.

COPY requirements.txt /app/
RUN pip install --no-cache-dir -r /app/requirements.txt

# The files belong to root: the app can read them but not change them.
COPY index.html favicon.svg AppIcon.png server.py community.py request_limits.py words.py relay.py /app/
COPY assets /app/assets
COPY Icons_SVG /app/Icons_SVG

USER appuser

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen(f\"http://127.0.0.1:{os.environ['PORT']}/healthz\", timeout=4)"]

CMD ["python", "server.py"]
