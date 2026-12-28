FROM python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e AS base

FROM base AS client-build
WORKDIR /build
COPY container/bundle.py container/bundle.py
COPY client/ client/
RUN python -B container/bundle.py

FROM base
RUN apk add --no-cache nginx && mkdir -p /state /app && chown 1000:1000 /state
WORKDIR /app
COPY --chmod=0444 server/*.py container/start.py container/gateway.py container/nginx.conf container/home-proxy.conf container/profile-owner.js VERSION ./
COPY --from=client-build --chmod=0444 /build/plugin.js ./
USER 1000:1000
RUN NAS_HOST=localhost:9121 NAS_SUBNET=127.0.0.0/8 NAS_GATEWAY=127.0.0.1 python -B start.py --check
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s --retries=3 CMD ["python","-B","start.py","--health"]
ENTRYPOINT ["python","-B","-u","start.py"]
