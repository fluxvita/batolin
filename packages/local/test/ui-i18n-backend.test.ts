import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { keepLanguage, type Language, languageForTests } from "../src/cli/language.ts";
import { noticeText, notYou } from "../src/cli/notices.ts";
import type { Client } from "../src/client.ts";
import { writeCloudFile } from "../src/cloud/cloud-file.ts";
import { localParts } from "../src/local/process.ts";
import { CliBackend, connectorFor, UI_API } from "../src/ui/backend.ts";
import { enrichNotice } from "../src/ui/notices.ts";
import { parseProposalPageLines } from "../src/ui/page/inbox-sheet.js";
import { RulesGuard } from "../src/ui/rules-guard.ts";
import { VERSION } from "../src/version.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  LAN_PIN,
  Sandbox,
  writeFileSync,
} from "./helpers.ts";

assertNotRoot();

// Backend localization contract for `batolin ui` (spec §4.13, decision 0054, #1295 Slice 1):
//   - `ui.info.language` follows `chosenLanguage` (`BATOLIN_LANG` -> `language.json` -> `LC_ALL`
//     -> `LC_MESSAGES` -> `AppleLanguages` -> `LANG` -> `"en"`).
//   - `CliBackend` locks `language` once in its constructor so `rules.check` and `rules.write`
//     always hash identical widening text (`widens_sha256`) even if `language.json` changes mid-run.
//   - `UiInbox`, `UiNotices`, `RulesGuard`, and `doctor` all use the locked language.

const NETWORK = Buffer.alloc(16, 0x2d).toString("base64url");
const PROPOSAL_ID = "Q".repeat(22);

function mockApple(t: TestContext, lang: string | null): void {
  const prev = languageForTests.apple;
  languageForTests.apple = () => lang;
  t.after(() => {
    if (prev === undefined) delete languageForTests.apple;
    else languageForTests.apple = prev;
  });
}

function makeCtx(home: string, env: Record<string, string | undefined> = {}): CommandContext {
  return {
    env: { BATOLIN_HOME: home, HOME: home, ...env },
    stdin: Readable.from([]),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    signal: new AbortController().signal,
    json: true,
  } as unknown as CommandContext;
}

function fakeClient(answer: (op: string, params: Record<string, unknown>) => unknown): Client {
  return {
    request: async (op: string, params: Record<string, unknown> = {}) => {
      const a = answer(op, params);
      if (a instanceof Error) throw a;
      return a;
    },
    onClose: () => {},
    close: () => {},
  } as unknown as Client;
}

describe("batolin ui backend language lock and localized services (0054, #1295)", () => {
  it("resolves ui.info.language via chosenLanguage priority and respects explicit test override", async (t) => {
    const sb = new Sandbox(t);
    mockApple(t, "zh-Hans-CN");

    const open = (env: Record<string, string | undefined>, language?: Language) => {
      const b = new CliBackend({
        ctx: makeCtx(sb.home, env),
        home: sb.home,
        connect: async () => fakeClient(() => ({})),
        ...(language === undefined ? {} : { language }),
      });
      b.begin(fakeClient(() => ({})));
      t.after(() => b.stop());
      return b;
    };

    // Fallback to AppleLanguages -> "zh"
    assert.deepEqual(await open({}).request("ui.info", {}, null), {
      api: UI_API,
      version: VERSION,
      presence: ["passphrase"],
      language: "zh",
    });

    // Explicit CliBackendOptions.language overrides Chinese macOS deterministically
    assert.deepEqual(await open({}, "en").request("ui.info", {}, null), {
      api: UI_API,
      version: VERSION,
      presence: ["passphrase"],
      language: "en",
    });

    // language.json overrides AppleLanguages
    keepLanguage(sb.home, "en");
    assert.equal(
      ((await open({}).request("ui.info", {}, null)) as { language: string }).language,
      "en",
    );

    // BATOLIN_LANG overrides language.json
    assert.equal(
      ((await open({ BATOLIN_LANG: "zh" }).request("ui.info", {}, null)) as { language: string })
        .language,
      "zh",
    );
  });

  it("locks language at CliBackend construction so widens_sha256 stays valid if language.json changes mid-session", async (t) => {
    const sb = new Sandbox(t);
    mockApple(t, null);
    keepLanguage(sb.home, "zh");

    const dir = join(sb.home, "lines", "team");
    const file = join(dir, "rules.json");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const narrow = JSON.stringify({ version: 1, names: ["orch"] });
    const openRules = JSON.stringify({ version: 1 });
    writeFileSync(file, narrow, { mode: 0o600 });

    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));

    const ctx = makeCtx(sb.home);
    const connect = connectorFor(ctx);
    const backend = new CliBackend({ ctx, home: sb.home, connect });
    backend.begin(await connect(null));
    t.after(() => backend.stop());

    const baseHash = createHash("sha256").update(narrow).digest("hex");
    const checked = (await backend.request(
      "rules.check",
      { line: "team", text: openRules, base_hash: baseHash },
      null,
    )) as { ok: boolean; widens: string[]; widens_sha256: string };
    assert.equal(checked.ok, true);
    assert.equal(checked.widens.length, 1);
    assert.match(checked.widens[0] ?? "", /\p{Script=Han}/u);

    // Mutating language.json mid-session must not change the running UI backend's language or hash.
    keepLanguage(sb.home, "en");
    assert.equal(
      ((await backend.request("ui.info", {}, null)) as { language: string }).language,
      "zh",
    );

    const written = (await backend.request(
      "rules.write",
      {
        line: "team",
        text: openRules,
        base_hash: baseHash,
        widens_sha256: checked.widens_sha256,
      },
      null,
    )) as Record<string, unknown>;
    assert.ok(written !== null && typeof written === "object");
  });

  it("RulesGuard localizes nothing_in_effect and widening diff lines when language is zh", async () => {
    const narrow = JSON.stringify({ version: 1, names: ["orch"] });
    const brokenHash = createHash("sha256").update("{ broken").digest("hex");
    const guard = new RulesGuard({
      language: "zh",
      isDeclared: () => false,
      ask: async (op) => {
        if (op === "line.list") return [{ line: "team", joined: false }];
        if (op === "rules.read") return { text: "{ broken", hash: brokenHash, state: "invalid" };
        if (op === "rules.show") return { source: "invalid", rules: null, defaulted: [] };
        return null;
      },
    });
    const judged = await guard.check({ line: "team", text: narrow, base_hash: brokenHash });
    assert.equal(judged.ok, true);
    assert.deepEqual(judged.widens, [
      "这条 line 现在没有可用的规则，消息都发不出去。保存后，这份规则就会生效。",
    ]);
  });

  it("localizes notice.list text and not_you advice in Chinese via CliBackend and enrichNotice", async (t) => {
    const sb = new Sandbox(t);
    const devAdded = {
      id: "n-zh-1",
      action: "device.added",
      device: "work-mac",
      reason: "device_code",
      at: 1_760_000_000,
    };

    const directZh = enrichNotice(devAdded, "the hub", "zh");
    assert.equal(directZh.text, noticeText(devAdded, "the hub", "zh"));
    assert.equal(directZh.not_you, notYou("the hub", "zh"));
    assert.match(directZh.text, /\p{Script=Han}/u);
    assert.match(directZh.not_you ?? "", /\p{Script=Han}/u);

    const client = fakeClient((op) => {
      if (op === "local.status") {
        return { cloud: { mode: "lan", state: "connected", device_id: "D".repeat(43) } };
      }
      if (op === "notice.list") return { notices: [devAdded], next: null };
      return {};
    });
    const b = new CliBackend({
      ctx: makeCtx(sb.home),
      home: sb.home,
      language: "zh",
      connect: async () => client,
    });
    b.begin(client);
    t.after(() => b.stop());

    const listed = (await b.request("notice.list", { said: false }, null)) as {
      notices: { text: string; not_you: string | null }[];
    };
    assert.equal(listed.notices.length, 1);
    assert.equal(listed.notices[0]?.text, noticeText(devAdded, "the hub", "zh"));
    assert.equal(listed.notices[0]?.not_you, notYou("the hub", "zh"));
  });

  it("localizes UiInbox proposals.list and proposal.show in Chinese while parseProposalPageLines still extracts check code and claimed name", async (t) => {
    const sb = new Sandbox(t);
    writeCloudFile(sb.home, {
      origin: "https://127.0.0.1:4321",
      device_id: "A".repeat(43),
      device_name: "admin-mac",
      ...LAN_PIN,
      network_id: NETWORK,
    });

    const content = {
      v: 1,
      origin: `lan:${NETWORK}`,
      proposal_id: PROPOSAL_ID,
      kind: "device.approve",
      initiator: { user: "lan:alice" },
      created: 1_800_000_000,
      exp: 1_800_000_900,
      params: {
        device: "B".repeat(43),
        confirm_key: "C".repeat(43),
        check_code: "WXYZ-9876",
        device_name: "field-laptop",
      },
    };

    const client = fakeClient((op, params) => {
      if (op === "cloud.control") {
        if (params["operation"] === "proposal.list") {
          return [
            {
              proposal_id: PROPOSAL_ID,
              kind: "device.approve",
              created: 1_800_000_000,
              expires_at: 1_800_000_900,
              may_confirm: true,
            },
          ];
        }
        if (params["operation"] === "proposal.show") {
          return { proposal_id: PROPOSAL_ID, state: "pending", content };
        }
      }
      return {};
    });

    const b = new CliBackend({
      ctx: makeCtx(sb.home),
      home: sb.home,
      language: "zh",
      connect: async () => client,
    });
    b.begin(client);
    t.after(() => b.stop());

    const proposals = (await b.request("proposals.list", {}, null)) as {
      proposal_id: string;
      title?: string;
    }[];
    assert.equal(proposals.length, 1);
    assert.match(proposals[0]?.title ?? "", /\p{Script=Han}/u);

    const shown = (await b.request("proposal.show", { proposal_id: PROPOSAL_ID }, null)) as {
      page: { title: string; widens: string[]; lines: string[] };
    };
    assert.match(shown.page.title, /\p{Script=Han}/u);
    assert.ok(shown.page.lines.some((l) => l.includes("核对码：WXYZ-9876")));

    const parsed = parseProposalPageLines(shown.page.lines);
    assert.equal(parsed.checkCode?.code, "WXYZ-9876");
    assert.equal(parsed.claimedName, '"field-laptop"');
    assert.ok(parsed.techLines.some((l) => l.includes("它的密钥：")));
    assert.ok(parsed.techLines.some((l) => l.includes("它的确认密钥：")));
  });
});
