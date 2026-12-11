FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt gunicorn
COPY . .
ENV HOST=0.0.0.0 PORT=8000 COOKIE_SECURE=1 TRUST_PROXY=1
EXPOSE 8000
CMD ["gunicorn","--workers","2","--bind","0.0.0.0:8000","--access-logfile","-","--error-logfile","-","app:app"]
