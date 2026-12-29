# 0016 流水线搬到 GitHub Actions

> 实现类的决定：主仓库搬到 GitHub 之后，合并前的检查由谁、怎么跑。不改变规格里的任何行为。取代 0002「流水线：GitLab CI」那一条；0002 的其余部分不变。

## 结论

- **流水线改用 GitHub Actions**（`.github/workflows/check.yml`），检查和 0002 定的一样，只调用 `package.json` 里的脚本：`typecheck`、`lint` 在 Node 24 上跑，`test` 在 Node 24 和 26 上各跑一次，都在 Linux 上，不用 root 跑（权限相关的测试遇到 root 会拒绝运行）。2026-12-29 起，拉取请求上 `test` 只在 Node 26 上跑，草稿不跑，转为待审查时才跑；`main` 和发布分支照旧两个都跑，发布前必须都通过。
- **触发**：pull request，以及推到 `main` 和发布分支（`release/**`，0017：发布工作流在它通过之后才发布）。同一个 pull request 有新的推送时，取消旧的那次运行；推送触发的不取消。
- **DCO 署名**（0002 说「以后再加」）现在加上：pull request 自己的每一个提交都要有一条 `Signed-off-by`，而且邮箱要和这个提交的作者一致（大小写不论）。合并提交，以及 `origin/main` 上已有的提交，不算这个 pull request 自己的（和 saveslot 的检查一样）。由仓库里的脚本 `scripts/check-dco.ts` 检查，不用现成的 action。
- **第三方 action 一律钉到提交 SHA**，旁边注明对应的 tag；令牌只读（`contents: read`），checkout 不把令牌留在工作目录里。
- `.gitlab-ci.yml` 先留着。GitLab 改成镜像、正式切换时再删掉它，也到那时再改 `CONTRIBUTING.md` 里「合并请求」的说法。

## 为什么 DCO 用自己的脚本

| 做法 | 为什么不选 |
|---|---|
| GitHub 上的 DCO App | 要给一个外部应用装进组织、授予权限；它的规则（例如合并提交怎么算、作者和署名怎么比）不在仓库里，换平台也带不走。 |
| 市面上现成的 DCO action | 同样要钉版本、审代码，规则藏在别人的代码里；而这件事本身只有几十行：列出 `base..head` 的提交，读 `Signed-off-by` 尾注，和作者邮箱比。 |

自己写的脚本和其它检查一样放在仓库里、有测试，本机也能跑（`node scripts/check-dco.ts origin/main HEAD`），只读仓库，不需要任何令牌。

规则定为「作者本人署名」：DCO 是作者本人的声明（`CONTRIBUTING.md`），别人代签不算。

范围排除两类提交，原因如下：

- **合并提交**：GitHub 网页上的「Update branch」生成的合并提交没有署名，外部贡献者常用它。合并提交在 squash 合并时也不会进 `main`。项目自己「合并提交也带 `-s`」的习惯照旧，只是检查不再强制。
- **`origin/main` 上已有的提交**：pull request 把 `main` 合进来、而它的 base 比 `main` 旧时，`base..head` 会混进 `main` 上的 squash 提交。这些提交的作者是托管平台的地址，署名却是本人的邮箱，会被误报。所以范围是 head 有、而 base 和 `origin/main` 都没有的提交。

只检查 pull request 里的提交，不回头检查 `main` 的历史。`main` 上已有一个早期提交没有署名，用户决定过不改写 `main` 的历史。

## 不在这里定的

- 发布（npm 包、provenance）的流水线：见下一份决定记录。
- 密钥扫描：仍然以后再加。
