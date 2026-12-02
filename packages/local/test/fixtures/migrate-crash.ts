// Test helper: opens the store at argv[2] and kills this process (SIGKILL) inside the migration
// to version argv[3], after its statements and before COMMIT. Prints nothing.
import { Store, storeFaults } from "../../src/local/store/store.ts";

const [, , path, version] = process.argv;
storeFaults.midMigration = (v) => {
  if (v === Number(version)) process.kill(process.pid, "SIGKILL");
};
Store.open(path as string);
process.exit(0); // not reached when the migration runs
