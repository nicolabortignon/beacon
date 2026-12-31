# Changelog

All notable changes to Beacon are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.0.1] - 2026-12-31

### Added
- Research notes (feature priorities and roles, Spectrum 2 implementation, client stack), system design and the v0.0.1 plan.
- Monorepo scaffold: Rust and npm workspaces, pinned toolchains, developer environment script.
- One-time NAS access bootstrap script.
- Server skeleton in Rust: health and readiness endpoints, configuration, database migrations on startup, the OpenAPI contract, security headers on every response and structured logs.
- Web app shell on React Spectrum 2, with Switzer and Geist Mono, responsive navigation and no third-party requests.
- Spectrum 2 design tokens, a React Native component kit and the mobile app shell, which connects to a Beacon server.
- Container image and Compose stack, NAS deploys from the Mac with backups and automatic rollback, an auto-updater on the NAS and the release script.
