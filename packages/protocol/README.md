# @fluxvita/batolin-protocol

The pure protocol modules of [batolin](https://github.com/fluxvita/batolin): names and subjects, the rules format, framing, strict JSON, errors and limits. `@fluxvita/batolin` depends on it; an adapter or client written apart from batolin can too.

Modules are imported by their file name, as `@fluxvita/batolin-protocol/<module>.ts` (for example `@fluxvita/batolin-protocol/subjects.ts`); the published package maps these to compiled JavaScript with type declarations.

Before 1.0 its interface may change in any release. Requires Node.js 24 or later.

Licensed under [Apache-2.0](LICENSE).
