FROM python:3.12-slim-bookworm

# Autolyrics (AGPL-3.0, https://github.com/PianoNic/autolyrics), pinned to a reviewed commit.
ARG AUTOLYRICS_REF=cad50b1efcae53097f8e58e959e35577f9baee4c
# CUDA wheels also run on the CPU. cu128 covers GTX 16xx up to RTX 50xx cards.
ARG TORCH_INDEX=https://download.pytorch.org/whl/cu128

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libsndfile1 curl git build-essential \
    && rm -rf /var/lib/apt/lists/*

ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PYTHONUNBUFFERED=1
WORKDIR /app

RUN pip install torch==2.8.0 torchaudio==2.8.0 --index-url "$TORCH_INDEX"
COPY requirements.txt constraints.txt ./
# torch is repeated so that no dependency can swap the build installed above.
RUN pip install -r requirements.txt -c constraints.txt \
    && pip install --no-deps audio-separator==0.47.0 swift-f0==0.3.0 \
        "autolyrics @ git+https://github.com/PianoNic/autolyrics@${AUTOLYRICS_REF}"
RUN apt-get purge -y git build-essential && apt-get autoremove -y

COPY lyrics_ai ./lyrics_ai
EXPOSE 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS http://localhost:8788/health || exit 1
CMD ["uvicorn", "lyrics_ai.server:create_app", "--factory", "--host", "0.0.0.0", "--port", "8788"]
