// The pool declares `cloudflare:test` behind a subpath export, so it has to be
// referenced explicitly for `SELF` and `env` to exist in the test files.
import '@cloudflare/vitest-plugin/types';
