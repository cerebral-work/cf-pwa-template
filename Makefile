.DEFAULT_GOAL := help

help: ## Show this help message
	@awk 'BEGIN { FS = ":.*##"; printf "Usage: make \033[36m<target>\033[0m\n" } \
		/^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5); next } \
		/^[a-zA-Z_0-9-]+:.*##/ { printf "  \033[36m%-24s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

##@ Quality & Gates

check: fmt-check lint typecheck knip zero-io test ## Run all static, Wave-0 domain, and unit/property gates
fmt: ## Format code with Biome
	bun x biome format --write .
fmt-check: ## Check code formatting with Biome
	bun x biome format .
lint: ## Run Biome lint restriction floor
	bun x biome lint .
typecheck: ## Run SvelteKit sync + strict svelte-check / tsc
	bun run check
knip: ## Check for dead files, unused exports, and unused dependencies
	bun x knip --no-progress
zero-io: ## Enforce Wave-0 domain zero-I/O, boundary parsing, DS tokens, and break-check
	bun run scripts/ts-quality-gate.ts --break-check
test: ## Run Vitest unit + fast-check property/DST suites (-j 2)
	bun x vitest run --pool=threads --poolOptions.threads.maxThreads=2
hygiene: check ## Alias for full static + property verification
smoke: test ## Run fast smoke verification
spiderlint: ## Run Spiderlint deep site, security-header, and agent-readiness audit (--concurrency 2)
	spiderlint audit "$${TARGET_URL:-http://127.0.0.1:8080}" --concurrency 2 --max-pages 50 --rules web-comprehensive,agents,insights,suggestions,security-headers --fail-on error
