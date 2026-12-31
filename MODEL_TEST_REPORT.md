# IMYAI 模型实测报告

- 测试时上游返回 `status=1` 的模型：87 个；插件现默认隐藏名称含「维护中」的 m305，因此 Magpie 实际展示 86 个。
- **标准模型标识**指 IMYAI `/models/list` 返回的 `model` 字段，也是适配器响应中的 `model`（已用 OpenAI SDK 验证 m265 → `deepseek-v4-1-flash-261214`）。
- `m265` 只是 Magpie 的路由键，避免数字键自动乱序；显示名称是上游 `modelName` 去掉表情标签。

## 总览

- ✅ 通过：60
- ❌ 上游自身异常：8
- ⏸ 被当日生成次数滑块拦截：19

## 通过的模型

| Magpie 路由ID | 显示名 | 标准模型标识（API 返回） | 结果 | 耗时 |
|---|---|---|---|---|
| `imyaigc/m265` | DeepSeek-V4.1-Flash-1214 | `deepseek-v4-1-flash-261214` | ✅ 通过 | 5.6s |
| `imyaigc/m228` | IMYAI-Agent-全能模型 | `sensenova-6.9-flash` | ✅ 通过 | 5.6s |
| `imyaigc/m3` | IMYAI-Ava-默认模型 | `sensenova-6.9-flash` | ✅ 通过 | 3.7s |
| `imyaigc/m310` | GPT-6.3-Astra | `gpt-6.3-astra` | ✅ 通过 | 6.7s |
| `imyaigc/m299` | GPT-6.2-Astra | `gpt-6.2-astra` | ✅ 通过 | 5.4s |
| `imyaigc/m300` | GPT-6.2-Sol | `gpt-6.2-sol` | ✅ 通过 | 5.2s |
| `imyaigc/m283` | GPT-6.1-Sol | `gpt-6.1-sol` | ✅ 通过 | 8.4s |
| `imyaigc/m249` | GPT-6-Luna | `gpt-6-luna` | ✅ 通过 | 11.0s |
| `imyaigc/m271` | GPT-6-Astra | `gpt-6-astra` | ✅ 通过 | 6.6s |
| `imyaigc/m276` | GPT-6-Sol | `gpt-6-sol` | ✅ 通过 | 4.1s |
| `imyaigc/m247` | GPT-5.6-Sol | `gpt-6-luna` | ✅ 通过 | 4.4s |
| `imyaigc/m248` | GPT-5.6-Terra | `gpt-6-luna` | ✅ 通过 | 5.3s |
| `imyaigc/m225` | GPT-5.6-luna | `gpt-6-luna` | ✅ 通过 | 14.7s |
| `imyaigc/m293` | Claude-Opus-5.6-CCMax | `claude-opus-5-6` | ✅ 通过 | 7.2s |
| `imyaigc/m241` | Claude-Sonnet-5-6-CCMax | `claude-sonnet-5-6` | ✅ 通过 | 7.3s |
| `imyaigc/m318` | Claude-Fable-5.2-CCMax | `claude-fable-5-2` | ✅ 通过 | 4.4s |
| `imyaigc/m306` | Claude-Sonnet-5.5 | `claude-sonnet-5-5` | ✅ 通过 | 3.6s |
| `imyaigc/m307` | Claude-Opus-5-5 | `claude-opus-5-5` | ✅ 通过 | 5.4s |
| `imyaigc/m289` | GPT-6.1-Terra | `gpt-6.1-terra` | ✅ 通过 | 3.0s |
| `imyaigc/m258` | Claude-Opus-5 | `claude-opus-5` | ✅ 通过 | 4.7s |
| `imyaigc/m16` | Qwen3.8-flash | `qwen3.8-flash` | ✅ 通过 | 7.9s |
| `imyaigc/m31` | 讯飞星火-Spark-X2.6 | `spark-x2.6` | ✅ 通过 | 2.4s |
| `imyaigc/m62` | metaso-长思考·V4 | `ds-r1` | ✅ 通过 | 3.9s |
| `imyaigc/m77` | metaso-极速·思考 | `fast_thinking` | ✅ 通过 | 5.8s |
| `imyaigc/m124` | Minimax-M3 | `minimax-m3` | ✅ 通过 | 5.6s |
| `imyaigc/m129` | DeepSeek-V3.2 | `deepseek-v3.2` | ✅ 通过 | 4.8s |
| `imyaigc/m202` | Gemini-3.1-pro | `gemini-3.8-flash` | ✅ 通过 | 7.3s |
| `imyaigc/m203` | Claude-Sonnet-4.6 | `claude-haiku-5-5` | ✅ 通过 | 4.8s |
| `imyaigc/m218` | Claude-Opus-4.7 | `claude-haiku-5-5` | ✅ 通过 | 4.7s |
| `imyaigc/m220` | kimi-k2.6 | `kimi-k2.6` | ✅ 通过 | 2.3s |
| `imyaigc/m222` | DeepSeek-V4-Pro | `deepseek-v4-pro-0813` | ✅ 通过 | 6.3s |
| `imyaigc/m226` | Hy-MT3-Pro | `hy-mt2-pro` | ✅ 通过 | 2.8s |
| `imyaigc/m231` | GLM-5.2 | `glm-5.2` | ✅ 通过 | 4.0s |
| `imyaigc/m233` | Claude-Opus-4.8 | `claude-opus-4-8` | ✅ 通过 | 6.0s |
| `imyaigc/m237` | Doubao‑Seed‑2.1-Pro | `doubao-seed-2-1-pro-260628` | ✅ 通过 | 4.5s |
| `imyaigc/m240` | Claude-Sonnet-5 | `claude-sonnet-5` | ✅ 通过 | 4.3s |
| `imyaigc/m243` | Claude-Fable-5 | `claude-fable-5` | ✅ 通过 | 6.0s |
| `imyaigc/m250` | Grok-4.5 | `grok-4.5` | ✅ 通过 | 5.1s |
| `imyaigc/m251` | U3-Pro-深度研究 | `u3-pro` | ✅ 通过 | 4.2s |
| `imyaigc/m252` | U3-深度研究 | `u3` | ✅ 通过 | 3.1s |
| `imyaigc/m253` | S3-Pro-深度搜索 | `s3-pro` | ✅ 通过 | 2.8s |
| `imyaigc/m254` | S3-深度搜索 | `s3` | ✅ 通过 | 2.5s |
| `imyaigc/m255` | kimi-k3 | `kimi-k3` | ✅ 通过 | 6.3s |
| `imyaigc/m256` | Gemini-3.6-flash | `gemini-3.6-flash` | ✅ 通过 | 4.9s |
| `imyaigc/m260` | Qwen3.8-max | `qwen3.8-flash` | ✅ 通过 | 5.0s |
| `imyaigc/m261` | Doubao‑Seed‑2.1-Turbo | `doubao-seed-2-1-turbo-260628` | ✅ 通过 | 3.6s |
| `imyaigc/m262` | Grok-4.6 | `grok-4.6` | ✅ 通过 | 5.8s |
| `imyaigc/m263` | Gemini-3.7-flash | `gemini-3.7-flash` | ✅ 通过 | 5.9s |
| `imyaigc/m264` | GLM-5.3 | `glm-5.3` | ✅ 通过 | 5.1s |
| `imyaigc/m267` | GLM-5.3-Flash | `glm-5.3-flash` | ✅ 通过 | 4.2s |
| `imyaigc/m268` | Claude-Opus-4.6 | `claude-haiku-5-5` | ✅ 通过 | 5.6s |
| `imyaigc/m269` | Hy4 | `hy4` | ✅ 通过 | 3.2s |
| `imyaigc/m270` | Gemini-3.8-flash | `gemini-3.8-flash` | ✅ 通过 | 11.0s |
| `imyaigc/m273` | Step-5 | `step-5` | ✅ 通过 | 3.4s |
| `imyaigc/m275` | 小米-MiMo-V2.6-Flash | `mimo-v2.6-flash` | ✅ 通过 | 4.1s |
| `imyaigc/m280` | LongCat-2.5 | `LongCat-2.5` | ✅ 通过 | 2.8s |
| `imyaigc/m281` | Muse-Spark-1.3 | `muse-spark-1.3` | ✅ 通过 | 8.6s |
| `imyaigc/m286` | Minimax-M3.1-Flash | `minimax-m3.1-flash` | ✅ 通过 | 3.8s |
| `imyaigc/m287` | kimi-k3.1-Pro | `kimi-k3.1-pro` | ✅ 通过 | 3.6s |
| `imyaigc/m288` | Muse-Wonder-1.0 | `muse-wonder-1.0` | ✅ 通过 | 4.3s |

## 上游自身异常

| Magpie 路由ID | 显示名 | 标准模型标识（API 返回） | 结果 | 耗时 |
|---|---|---|---|---|
| `imyaigc/m284` | Claude-Haiku-5.5 | `claude-haiku-5-5` | ❌ 上游报错：上游模型异常 | 6.4s |
| `imyaigc/m46` | metaso-极速·搜索 | `fast` | ❌ 上游报错：网络错误 | 0.6s |
| `imyaigc/m127` | kimi-k2.5 | `kimi-k2.5` | ❌ 上游报错：上游模型异常 | 4.7s |
| `imyaigc/m213` | GLM-5.1 | `glm-5.1` | ❌ 上游报错：上游模型异常 | 3.3s |
| `imyaigc/m232` | kimi-k2.7-code | `kimi-k2.7-code` | ❌ 上游报错：上游模型异常 | 2.3s |
| `imyaigc/m274` | 小米-MiMo-V2.6-Pro | `mimo-v2.6-pro` | ❌ 上游报错：上游模型异常 | 3.6s |
| `imyaigc/m279` | Grok-4.7 | `grok-4.7` | ❌ 上游报错：上游模型异常 | 3.4s |
| `imyaigc/m285` | Gemini-4-Argon | `gemini-4-argon` | ❌ 上游报错：上游模型异常 | 5.3s |

## 未完成（当日100次生成滑块限制，不是模型本身结论）

| Magpie 路由ID | 显示名 | 标准模型标识（API 返回） | 结果 | 耗时 |
|---|---|---|---|---|
| `imyaigc/m291` | kimi-k3.1-Pro-Highspeed | `kimi-k3.1-pro-highspeed` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.4s |
| `imyaigc/m292` | kimi-k2.8-preview | `kimi-k2.8-preview` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.4s |
| `imyaigc/m294` | Gemini-4-Carbon | `gemini-4-carbon` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.6s |
| `imyaigc/m295` | Gemini-4-Hydrogen | `gemini-4-hydrogen` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.4s |
| `imyaigc/m296` | ERNIE-5.5-Flash-Preview | `ernie-5.5-flash-preview` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.4s |
| `imyaigc/m297` | Qwen4-max | `qwen4-max` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.6s |
| `imyaigc/m298` | Hy4-flash | `hy4-flash` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.4s |
| `imyaigc/m301` | Gemini-4-Neon | `gemini-4-neon` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.6s |
| `imyaigc/m302` | GLM-5.4 | `glm-5.4` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.6s |
| `imyaigc/m303` | Minimax-M4 | `minimax-m4` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.5s |
| `imyaigc/m305` | Claude-Fable-5.2（维护中） | `claude-fable-5-2` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.5s |
| `imyaigc/m309` | Claude-Fable-5.1 | `claude-fable-5-1` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.5s |
| `imyaigc/m311` | MiniMax-M4-Highspeed | `minimax-m4-highspeed` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.4s |
| `imyaigc/m312` | SenseNova 6.9 Flash | `sensenova-6.9-flash` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.6s |
| `imyaigc/m313` | Doubao‑Seed‑2.2-Turbo | `doubao-seed-2-2-turbo-261215` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.5s |
| `imyaigc/m314` | Gemini-Helium | `gemini-helium` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.4s |
| `imyaigc/m315` | Coze-2.2-Turbo | `coze-2-2-turbo-261215` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.5s |
| `imyaigc/m316` | Muse-Ember-1.1 | `muse-ember-1.1` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.4s |
| `imyaigc/m317` | kimi-k3.2-Flash | `kimi-k3.2-flash` | ⏸ 未测完：IMYAI 当日100次滑块限制 | 1.4s |

## 第三方 SDK 实测

官方 OpenAI Python SDK 3.77.0：
- `models.list` 返回 126 个目录条目。
- 非流式 `model="m265"` → 响应 `model="deepseek-v4-1-flash-261214"`，内容「第三方SDK正常」。
- 流式同样返回 `model="deepseek-v4-1-flash-261214"`，内容「流式正常」，reasoning 120 字。

说明：修复前响应回显内部别名 `m265`；修复后响应与账本使用标准上游模型标识。Magpie 路由键仍保留 `m<id>` 是为了唯一性和精选排序。
