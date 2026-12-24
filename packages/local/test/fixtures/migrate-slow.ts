// Test helper: opens the store at argv[2] and, inside its first migration, says "in" and stays
// there argv[3] ms, its transaction open. Prints "done" once the store is open.
import { writeSync } from "node:fs";
import { Store, storeFaults } from "../../src/local/store/store.ts";

const [, , path, ms] = process.argv;
let first = true;
storeFaults.midMigration = () => {
  if (!first) return;
  first = false;
  writeSync(1, "in\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms));
};
Store.open(path as string).close();
writeSync(1, "done\n");
