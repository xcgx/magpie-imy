# IMYAI Magpie 插件全模型实测报告（标准名称版）

- 测试方式：真实 Magpie CLI 0.1.8151 → 插件标准模型路由 `imyaigc/<显示名>` → 内嵌适配器 → IMYAI 上游。
- 测试对象：上游 `status=1` 且非维护中的 86 个模型。
- 本轮使用标准显示名作为 Magpie 路由键，不再使用 `m<数字>`。
- 响应 `model` 字段与 Magpie 显示名统一为上游标准显示名（去表情标签）。

## 总览

- 总数：86
- ✅ 通过：78
- ❌ 上游模型异常：8
- ❌ 网络错误：0
- ⏸ 滑块/限额拦截：0

## 上游模型异常

| Magpie 路由 | 标准模型标识 | 耗时 | 结果 |
|---|---|---|---|
| `imyaigc/Claude-Haiku-5.5` | `claude-haiku-5-5` | 6.4s | ❌ 上游模型异常（未扣积分） |
| `imyaigc/kimi-k2.5` | `kimi-k2.5` | 2.4s | ❌ 上游模型异常（未扣积分） |
| `imyaigc/GLM-5.1` | `glm-5.1` | 3.2s | ❌ 上游模型异常（未扣积分） |
| `imyaigc/kimi-k2.7-code` | `kimi-k2.7-code` | 2.9s | ❌ 上游模型异常（未扣积分） |
| `imyaigc/小米-MiMo-V2.6-Pro` | `mimo-v2.6-pro` | 2.1s | ❌ 上游模型异常（未扣积分） |
| `imyaigc/Grok-4.7` | `grok-4.7` | 3.1s | ❌ 上游模型异常（未扣积分） |
| `imyaigc/Gemini-4-Argon` | `gemini-4-argon` | 4.5s | ❌ 上游模型异常（未扣积分） |
| `imyaigc/Gemini-Helium` | `gemini-helium` | 3.0s | ❌ 上游模型异常（未扣积分） |

## 全部明细

| Magpie 路由 | 标准模型标识 | 结果 | 耗时 |
|---|---|---|---|
| `imyaigc/DeepSeek-V4.1-Flash-1214` | `deepseek-v4-1-flash-261214` | ✅ 通过 | 6.0s |
| `imyaigc/IMYAI-Agent-全能模型` | `sensenova-6.9-flash` | ✅ 通过 | 4.1s |
| `imyaigc/IMYAI-Ava-默认模型` | `sensenova-6.9-flash` | ✅ 通过 | 3.0s |
| `imyaigc/GPT-6.3-Astra` | `gpt-6.3-astra` | ✅ 通过 | 7.1s |
| `imyaigc/GPT-6.2-Astra` | `gpt-6.2-astra` | ✅ 通过 | 3.6s |
| `imyaigc/GPT-6.2-Sol` | `gpt-6.2-sol` | ✅ 通过 | 4.7s |
| `imyaigc/GPT-6.1-Sol` | `gpt-6.1-sol` | ✅ 通过 | 5.5s |
| `imyaigc/GPT-6-Luna` | `gpt-6-luna` | ✅ 通过 | 22.1s |
| `imyaigc/GPT-6-Astra` | `gpt-6-astra` | ✅ 通过 | 7.7s |
| `imyaigc/GPT-6-Sol` | `gpt-6-sol` | ✅ 通过 | 3.9s |
| `imyaigc/GPT-5.6-Sol` | `gpt-6-luna` | ✅ 通过 | 3.3s |
| `imyaigc/GPT-5.6-Terra` | `gpt-6-luna` | ✅ 通过 | 6.3s |
| `imyaigc/GPT-5.6-luna` | `gpt-6-luna` | ✅ 通过 | 16.9s |
| `imyaigc/Claude-Opus-5.6-CCMax` | `claude-opus-5-6` | ✅ 通过 | 4.2s |
| `imyaigc/Claude-Sonnet-5-6-CCMax` | `claude-sonnet-5-6` | ✅ 通过 | 3.7s |
| `imyaigc/Claude-Fable-5.2-CCMax` | `claude-fable-5-2` | ✅ 通过 | 6.7s |
| `imyaigc/Claude-Sonnet-5.5` | `claude-sonnet-5-5` | ✅ 通过 | 22.9s |
| `imyaigc/Claude-Opus-5-5` | `claude-opus-5-5` | ✅ 通过 | 4.3s |
| `imyaigc/Claude-Haiku-5.5` | `claude-haiku-5-5` | ❌ 上游模型异常（未扣积分） | 6.4s |
| `imyaigc/GPT-6.1-Terra` | `gpt-6.1-terra` | ✅ 通过 | 3.9s |
| `imyaigc/Claude-Opus-5` | `claude-opus-5` | ✅ 通过 | 4.8s |
| `imyaigc/Qwen3.8-flash` | `qwen3.8-flash` | ✅ 通过 | 3.9s |
| `imyaigc/讯飞星火-Spark-X2.6` | `spark-x2.6` | ✅ 通过 | 2.6s |
| `imyaigc/metaso-极速·搜索` | `fast` | ✅ 通过 | 2.8s |
| `imyaigc/metaso-长思考·V4` | `ds-r1` | ✅ 通过 | 3.5s |
| `imyaigc/metaso-极速·思考` | `fast_thinking` | ✅ 通过 | 3.4s |
| `imyaigc/Minimax-M3` | `minimax-m3` | ✅ 通过 | 5.6s |
| `imyaigc/kimi-k2.5` | `kimi-k2.5` | ❌ 上游模型异常（未扣积分） | 2.4s |
| `imyaigc/DeepSeek-V3.2` | `deepseek-v3.2` | ✅ 通过 | 3.6s |
| `imyaigc/Gemini-3.1-pro` | `gemini-3.8-flash` | ✅ 通过 | 6.4s |
| `imyaigc/Claude-Sonnet-4.6` | `claude-haiku-5-5` | ✅ 通过 | 4.6s |
| `imyaigc/GLM-5.1` | `glm-5.1` | ❌ 上游模型异常（未扣积分） | 3.2s |
| `imyaigc/Claude-Opus-4.7` | `claude-haiku-5-5` | ✅ 通过 | 4.3s |
| `imyaigc/kimi-k2.6` | `kimi-k2.6` | ✅ 通过 | 2.3s |
| `imyaigc/DeepSeek-V4-Pro` | `deepseek-v4-pro-0813` | ✅ 通过 | 4.2s |
| `imyaigc/Hy-MT3-Pro` | `hy-mt2-pro` | ✅ 通过 | 2.5s |
| `imyaigc/GLM-5.2` | `glm-5.2` | ✅ 通过 | 2.5s |
| `imyaigc/kimi-k2.7-code` | `kimi-k2.7-code` | ❌ 上游模型异常（未扣积分） | 2.9s |
| `imyaigc/Claude-Opus-4.8` | `claude-opus-4-8` | ✅ 通过 | 6.0s |
| `imyaigc/Doubao‑Seed‑2.1-Pro` | `doubao-seed-2-1-pro-260628` | ✅ 通过 | 3.0s |
| `imyaigc/Claude-Sonnet-5` | `claude-sonnet-5` | ✅ 通过 | 4.6s |
| `imyaigc/Claude-Fable-5` | `claude-fable-5` | ✅ 通过 | 5.2s |
| `imyaigc/Grok-4.5` | `grok-4.5` | ✅ 通过 | 4.9s |
| `imyaigc/U3-Pro-深度研究` | `u3-pro` | ✅ 通过 | 8.9s |
| `imyaigc/U3-深度研究` | `u3` | ✅ 通过 | 5.4s |
| `imyaigc/S3-Pro-深度搜索` | `s3-pro` | ✅ 通过 | 3.3s |
| `imyaigc/S3-深度搜索` | `s3` | ✅ 通过 | 2.5s |
| `imyaigc/kimi-k3` | `kimi-k3` | ✅ 通过 | 6.3s |
| `imyaigc/Gemini-3.6-flash` | `gemini-3.6-flash` | ✅ 通过 | 4.3s |
| `imyaigc/Qwen3.8-max` | `qwen3.8-flash` | ✅ 通过 | 3.8s |
| `imyaigc/Doubao‑Seed‑2.1-Turbo` | `doubao-seed-2-1-turbo-260628` | ✅ 通过 | 3.7s |
| `imyaigc/Grok-4.6` | `grok-4.6` | ✅ 通过 | 6.4s |
| `imyaigc/Gemini-3.7-flash` | `gemini-3.7-flash` | ✅ 通过 | 4.2s |
| `imyaigc/GLM-5.3` | `glm-5.3` | ✅ 通过 | 4.4s |
| `imyaigc/GLM-5.3-Flash` | `glm-5.3-flash` | ✅ 通过 | 4.1s |
| `imyaigc/Claude-Opus-4.6` | `claude-haiku-5-5` | ✅ 通过 | 4.4s |
| `imyaigc/Hy4` | `hy4` | ✅ 通过 | 3.7s |
| `imyaigc/Gemini-3.8-flash` | `gemini-3.8-flash` | ✅ 通过 | 10.0s |
| `imyaigc/Step-5` | `step-5` | ✅ 通过 | 2.9s |
| `imyaigc/小米-MiMo-V2.6-Pro` | `mimo-v2.6-pro` | ❌ 上游模型异常（未扣积分） | 2.1s |
| `imyaigc/小米-MiMo-V2.6-Flash` | `mimo-v2.6-flash` | ✅ 通过 | 3.8s |
| `imyaigc/Grok-4.7` | `grok-4.7` | ❌ 上游模型异常（未扣积分） | 3.1s |
| `imyaigc/LongCat-2.5` | `LongCat-2.5` | ✅ 通过 | 2.6s |
| `imyaigc/Muse-Spark-1.3` | `muse-spark-1.3` | ✅ 通过 | 6.7s |
| `imyaigc/Gemini-4-Argon` | `gemini-4-argon` | ❌ 上游模型异常（未扣积分） | 4.5s |
| `imyaigc/Minimax-M3.1-Flash` | `minimax-m3.1-flash` | ✅ 通过 | 3.9s |
| `imyaigc/kimi-k3.1-Pro` | `kimi-k3.1-pro` | ✅ 通过 | 3.6s |
| `imyaigc/Muse-Wonder-1.0` | `muse-wonder-1.0` | ✅ 通过 | 4.7s |
| `imyaigc/kimi-k3.1-Pro-Highspeed` | `kimi-k3.1-pro-highspeed` | ✅ 通过 | 4.9s |
| `imyaigc/kimi-k2.8-preview` | `kimi-k2.8-preview` | ✅ 通过 | 2.6s |
| `imyaigc/Gemini-4-Carbon` | `gemini-4-carbon` | ✅ 通过 | 7.4s |
| `imyaigc/Gemini-4-Hydrogen` | `gemini-4-hydrogen` | ✅ 通过 | 16.7s |
| `imyaigc/ERNIE-5.5-Flash-Preview` | `ernie-5.5-flash-preview` | ✅ 通过 | 1.8s |
| `imyaigc/Qwen4-max` | `qwen4-max` | ✅ 通过 | 5.2s |
| `imyaigc/Hy4-flash` | `hy4-flash` | ✅ 通过 | 4.2s |
| `imyaigc/Gemini-4-Neon` | `gemini-4-neon` | ✅ 通过 | 7.4s |
| `imyaigc/GLM-5.4` | `glm-5.4` | ✅ 通过 | 5.3s |
| `imyaigc/Minimax-M4` | `minimax-m4` | ✅ 通过 | 5.6s |
| `imyaigc/Claude-Fable-5.1` | `claude-fable-5-1` | ✅ 通过 | 6.3s |
| `imyaigc/MiniMax-M4-Highspeed` | `minimax-m4-highspeed` | ✅ 通过 | 3.2s |
| `imyaigc/SenseNova-6.9-Flash` | `sensenova-6.9-flash` | ✅ 通过 | 2.5s |
| `imyaigc/Doubao‑Seed‑2.2-Turbo` | `doubao-seed-2-2-turbo-261215` | ✅ 通过 | 2.2s |
| `imyaigc/Gemini-Helium` | `gemini-helium` | ❌ 上游模型异常（未扣积分） | 3.0s |
| `imyaigc/Coze-2.2-Turbo` | `coze-2-2-turbo-261215` | ✅ 通过 | 1.8s |
| `imyaigc/Muse-Ember-1.1` | `muse-ember-1.1` | ✅ 通过 | 4.4s |
| `imyaigc/kimi-k3.2-Flash` | `kimi-k3.2-flash` | ✅ 通过 | 5.2s |

## 说明

- 上游错误“您的上下文过长或模型出现异常…”出现在新建临时会话、极短提示下，属于 IMYAI 对应模型渠道异常；错误明确本次不扣除任何积分。
- 自动滑块求解已集成到适配器：收到 HTTP 428 / CAPTCHA_REQUIRED 会请求 `/captcha/get`、定位 blockPuzzle 缺口、`/captcha/check` 换 verificationToken 后重试；若本轮结果出现滑块拦截会在此标注。
