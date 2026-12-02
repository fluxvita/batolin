// Test helper: runs each data-directory file operation on one path and prints the outcome of
// each as JSON. Run in a child process with a timeout, so a blocking open shows up as a kill
// instead of hanging the test runner.
import { appendOwnFile, createOwnFile, readOwnFile } from "../../src/files.ts";

const path = process.argv[2] as string;
const outcome = (f: () => unknown) => {
  try {
    return { ok: f() };
  } catch (err) {
    return { error: (err as Error).message };
  }
};
process.stdout.write(
  `${JSON.stringify({
    read: outcome(() => readOwnFile(path)),
    append: outcome(() => appendOwnFile(path, "x")),
    create: outcome(() => createOwnFile(path, "x")),
  })}\n`,
);
