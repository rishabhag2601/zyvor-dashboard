# Tests

Vitest suite for the self-serve onboarding work (store registry, signup,
SETUP-mode guard, tenant isolation). Every test runs against throwaway DB files
in a temp folder (`globalSetup.mjs`); the real `prisma/*.db` files are never
opened.

Vitest is not in `package.json` on purpose: adding it re-resolved ~300 entries
of the lockfile on this box. Run it from a separate install:

```sh
npm install --prefix ~/.cache/onboarding-tools vitest@3.2.7   # once
npm test
```

`npm test` runs `~/.cache/onboarding-tools/node_modules/.bin/vitest run --config tests/vitest.config.mjs`.
