# Local container deployment

Copy `.env.example` to `.env`, edit the destination, key and HTTPS origin following the [README](../README.md), then run `docker compose up -d --build`. No Actions, registry account or published fork image is needed. Only loopback port 8080 is published. Set the reverse proxy upstream to `127.0.0.1:8080` on the Docker host. The named volume holds SQLite, including its WAL. Run one replica and keep the volume through upgrades. `docker compose down -v` deletes pending decisions.
