// Minimal types for vitest's globals (vitest itself is not a dependency of
// this repo, see tests/README.md).
declare function describe(name: string, fn: () => void | Promise<void>): void;
declare function it(name: string, fn: () => void | Promise<void>): void;
declare function beforeAll(fn: () => void | Promise<void>): void;
declare function afterAll(fn: () => void | Promise<void>): void;
declare function beforeEach(fn: () => void | Promise<void>): void;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare function expect(value: unknown): any;
