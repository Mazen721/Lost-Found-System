// Test-only environment defaults, loaded before any test file imports the
// app. Unit suites that import services transitively load config/env,
// which (since the production-hardening pass) refuses to boot without
// MONGODB_URI/JWT_SECRET. Integration helpers override MONGODB_URI with
// their in-memory replica set. These values are dummies, never deployed.
process.env.NODE_ENV ??= 'test';
process.env.MONGODB_URI ??= 'mongodb://localhost:27017/campuscare-test';
process.env.JWT_SECRET ??= 'test-only-jwt-secret-for-vitest-0123456789abcdef';
