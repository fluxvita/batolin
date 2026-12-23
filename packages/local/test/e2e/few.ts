// Which end-to-end tests of several devices run. All of them, unless BATOLIN_E2E_FEW=1: then
// several-devices.test.ts alone, the others said to be skipped. CI sets it on the older Node.js
// line, but not on a release branch (.github/workflows/check.yml): how the processes work together
// hardly depends on the Node.js version, and all of them on both took a minute more.

/** A test's `skip` where only a few run: why it does not, or false. */
export const NOT_AMONG_FEW: false | string =
  process.env["BATOLIN_E2E_FEW"] === "1"
    ? "NOT RUN here (BATOLIN_E2E_FEW=1): it runs on the other Node.js version, and on both on a release branch"
    : false;
