FROM rust:1-bookworm AS builder
WORKDIR /build

COPY Cargo.toml Cargo.lock ./
COPY src ./src

RUN cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
  && rm -rf /var/lib/apt/lists/* \
  && useradd -m -u 1000 user

WORKDIR /home/user/app
COPY --from=builder /build/target/release/lumen_vault_3d /home/user/app/lumen_vault_3d
COPY static /home/user/app/static
RUN mkdir -p /home/user/app/data && chown -R user:user /home/user/app

USER user
ENV PORT=7860
ENV VAULT_DATA_DIR=/home/user/app/data
ENV VAULT_STATIC_DIR=/home/user/app/static
EXPOSE 7860

CMD ["./lumen_vault_3d"]

