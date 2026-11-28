# 外包核实结果（原始输出存档）

把 DeepSeek 等外部模型按 `docs/prompts/deepseek-data-verification.md` 返回的结果原样存在这里，一批一个文件，例如 `deepseek-batch1.md`（直接粘贴整段回复，含 ```json 代码块即可）。

```bash
npm run import:external -- data/external/deepseek-batch1.md     # 重新抓官网、逐字校验引用 → data/review/
npm run review -- list                                          # 人工审核
npm run review -- show <id>
npm run review -- approve <id>                                  # 写入 data/overrides/verified.json 并重建数据
npx tsx scripts/data-gate.ts                                    # 看上线门槛进度
```

导入时不信任模型自己的说法：每条引用都会重新抓取 source_url 逐字比对，数字/日期/资格类还要过证据强度检查；第三方来源（维基、Reddit、中介博客、榜单等）直接拒收；声称停办的只记录、不自动删除，由人工确认后加进 `scripts/build-data.ts` 的停办名单。
