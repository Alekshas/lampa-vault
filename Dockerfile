FROM python:3.13-alpine
RUN apk add --no-cache nginx && mkdir -p /state /app && chown 1000:1000 /state
WORKDIR /app
COPY --chmod=0444 backend.py plugin.js VERSION nginx.conf start.py ./
USER 1000:1000
RUN NAS_HOST=localhost:9121 NAS_SUBNET=127.0.0.0/8 NAS_GATEWAY=127.0.0.1 python -B start.py --check
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s --retries=3 CMD ["python","-B","start.py","--health"]
ENTRYPOINT ["python","-B","-u","start.py"]
