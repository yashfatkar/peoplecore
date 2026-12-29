FROM python:3.13-slim
WORKDIR /app
COPY intelligence/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd app
COPY intelligence/app ./app
USER app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
