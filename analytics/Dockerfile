FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
COPY requirements-semantic.txt .
RUN pip install --no-cache-dir torch==2.6.0 --index-url https://download.pytorch.org/whl/cpu
RUN pip install --no-cache-dir -r requirements.txt -r requirements-semantic.txt
RUN python -c "from huggingface_hub import snapshot_download; snapshot_download('sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2', revision='e8f8c211226b894fcb81acc59f3b34ba3efd5f42', local_dir='/opt/embedding-model', allow_patterns=['*.json','*.safetensors','*.txt','1_Pooling/*'])"
ENV HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 EMBEDDINGS_MODEL_PATH=/opt/embedding-model OMP_NUM_THREADS=1 TOKENIZERS_PARALLELISM=false
COPY app ./app
RUN mkdir -p modelos
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD python -c "import urllib.request as u; u.urlopen('http://localhost:8000/salud')" || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
