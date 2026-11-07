FROM python:3.12-slim
WORKDIR /app
COPY analytics/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt sqlparse==0.5.3
COPY analytics/app /app/app
COPY db/schema.sql /data/schema.sql
COPY db/migraciones /data/migraciones
COPY db/seed/demo.json /data/demo.json
COPY deploy/*.py /ops/
RUN mkdir -p /app/modelos
ENV PYTHONPATH=/app
ENTRYPOINT ["python", "/ops/operaciones.py"]
