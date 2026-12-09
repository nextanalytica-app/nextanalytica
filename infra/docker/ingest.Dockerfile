# The Go ingest: Kafka "events" into ClickHouse. A static binary on a distroless base.
FROM golang:1.27.3 AS build
WORKDIR /src
COPY services/ingest/go.mod services/ingest/go.sum ./
RUN go mod download
COPY services/ingest/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /ingest .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /ingest /ingest
USER nonroot
ENTRYPOINT ["/ingest"]
