import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { grantsOthers, grantsOthersModify, parseAclListing } from "../src/acl.ts";

// Real `/bin/ls -lde -f` output from macOS 26 (user name changed).
const SAMPLE = `drwx------@  2 alice  wheel    64  2 Dec 12:09 a
 0: group:everyone allow list,search
drwx------@  2 alice  wheel    64  2 Dec 12:09 b
 0: group:everyone deny delete
 1: group:staff allow add_file,delete_child
drwx------@  3 alice  wheel    96  2 Dec 12:09 c d
 0: user:alice allow list,add_file,file_inherit,directory_inherit
drwxr-xr-x@  2 alice  wheel    64  2 Dec 12:09 c d/child
 0: user:alice inherited allow list,add_file,file_inherit,directory_inherit
drwxr-x---+ 40 alice  staff  1280  2 Dec 12:08 /Users/alice
 0: group:everyone deny delete
drwxr-xr-x  22 root    wheel   704  6 Nov 13:12 /
drwx------@ 2 alice  wheel  64  2 Dec 12:15 e
 0: group:staff allow add_file,delete_child,directory_inherit,only_inherit
`;

describe("ACL listing", () => {
  // Fails if entries are attached to the wrong path, or fields are misread.
  it("parses entries per path, in order", () => {
    const acls = parseAclListing(SAMPLE, 7);
    assert.deepEqual(acls[0], [
      {
        principal: "group:everyone",
        allow: true,
        inherited: false,
        permissions: ["list", "search"],
      },
    ]);
    assert.equal(acls[1]?.length, 2);
    assert.deepEqual(acls[1]?.[0], {
      principal: "group:everyone",
      allow: false,
      inherited: false,
      permissions: ["delete"],
    });
    assert.equal(acls[3]?.[0]?.inherited, true);
    assert.deepEqual(acls[5], []);
  });

  // Fails if an unexpected shape passes silently instead of refusing.
  it("rejects output it does not recognize", () => {
    assert.throws(() => parseAclListing(SAMPLE, 6), /expected 6 entries/);
    assert.throws(() => parseAclListing(" 0: group:everyone allow list\n", 1), /unrecognized/);
    assert.throws(
      () => parseAclListing("drwx------  2 a  b  64  2 Dec 12:09 a\n 0: something odd\n", 1),
      /unrecognized ACL line/,
    );
  });

  // Fails if deny entries or the owner's own entries count against a directory, or someone
  // else's allow entries do not.
  it("judges entries for the data directory and its ancestors", () => {
    const [a, b, c, , home] = parseAclListing(SAMPLE, 7);
    assert.equal(grantsOthers(a ?? [], "alice")?.principal, "group:everyone");
    assert.equal(grantsOthers(c ?? [], "alice"), null, "the owner's own entry");
    assert.equal(grantsOthers(home ?? [], "alice"), null, "deny entries do not count");
    assert.equal(grantsOthersModify(a ?? [], "alice"), null, "list and search do not modify");
    assert.equal(grantsOthersModify(b ?? [], "alice")?.principal, "group:staff");
    assert.equal(grantsOthers(c ?? [], "bob")?.principal, "user:alice", "another user's entry");
    const onlyInherit = parseAclListing(SAMPLE, 7)[6] ?? [];
    assert.equal(
      grantsOthersModify(onlyInherit, "alice")?.principal,
      "group:staff",
      "only_inherit",
    );
  });
});
