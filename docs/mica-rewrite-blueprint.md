# Mica v0.4.0 全量重写审计与架构蓝图

> **审计基准**：`HEAD = 1c9a4ac`（`v0.3.18`），只读全量代码审计，**未修改任何业务代码**。  
> **审计范围**：`app/src/c/`（107 文件，17,143 LOC）、`app/src/pkjs/`（50 `.js` 文件 10,624 LOC + `config.json` 852 LOC）、`test/`（11 文件，2,287 LOC）、`app/package.json` 及 `app/resources/`，合计 **169 源码/测试文件、30,906 LOC**。  
> **已拍板核心约束（jian）**：
> 1. **功能全保留、代码全重写、彻底脱离 Billy/Bobby**（零 `billy`/`bobby` 命名、协议、死代码与产品假设）。
> 2. **保留现有商店 UUID，其余契约从零设计**：保留现有 Mica UUID（`200ccc4b-d077-429b-919d-bc7faff368a8`，以 v0.4.0 更新顶上现有商店列表 `aaa6d001f0804661b582b085`）；`messageKey`、`persist` key、Clay 配置键、`localStorage` 键全部以架构干净为唯一标准从零重设计、不做兼容，新版首次启动自动清理旧键残留数据。
> 3. **待机主页 UI 原样保留**：主页对讲机 LCD 频道待机界面布局与视觉构成原样沿用；其余所有界面（会话窗、频道内页、菜单、响铃页、设置页等）全部自由重新设计。
> 4. **语音识别（STT）为重写第一优先级（P0）**：端到端彻底重设计、内建手机端 WAV 取证能力、确立不可逾越的真机验证门禁（严禁只凭模拟器/harness 证据交付）。

---

## 目录

1. [一、功能与行为全清单（以代码为准）](#一功能与行为全清单以代码为准)
2. [二、Billy / Bobby 遗产图谱](#二billy--bobby-遗产图谱)
3. [三、缺陷与技术债务目录](#三缺陷与技术债务目录)
4. [四、语音识别（STT）专项重设计（P0）](#四语音识别stt专项重设计p0)
5. [五、v0.4.0 重写蓝图](#五v040-重写蓝图)

---

## 一、功能与行为全清单（以代码为准）

### 1.1 运行目标与启动生命周期

| 项目 | 现版代码事实 | 代码依据 |
|---|---|---|
| 目标平台 | 仅 `emery`（200×228 彩屏、RGB 背光、触屏、麦克风、扬声器） | `app/package.json:59-61` |
| 启动初始化顺序 | `memory_pressure` → `version` → `consent_migrate` → `settings` → `app_touch_navigation_enable(true)` → `conversation_manager`（申请 1024/1024）→ `image_manager`（申请 1024 inbox）→ `events_app_message_open()` → `prompt_inbox` → `alarm_manager` → `health_snapshot` → `speaker_audio` → `i18n` → `fonts_load` | `app/src/c/assistant.c:121-141` |
| 闹钟唤醒启动 | 若 `launch_reason() == APP_LAUNCH_WAKEUP` 且匹配本地已存 `WakeupId`，直接推入 `AlarmWindow`，跳过主页 | `app/src/c/assistant.c:168-170`, `app/src/c/alarms/manager.c:423-445` |
| 首次协议引导 | 若 `PERSIST_KEY_CONSENTS_COMPLETED < 1`，推入 3 阶段 `ConsentWindow`（LLM 警告 → Gemini 同意 → 位置同意） | `app/src/c/assistant.c:171-172`, `app/src/c/consent/consent.c:80-328` |
| 快速启动（Quick Launch） | `1`（默认）：直接推入 `SessionWindow`（60 s 超时退出）；`2`：直接推入 `SessionWindow`（不超时）；`3`：打开 `RootWindow` | `app/src/c/assistant.c:39,174-181` |
| 版本更新弹窗 | 每次主/次版本号变化（非首次启动）推送硬编码 `CHANGELOG_1_5` 窗口 | `app/src/c/assistant.c:186`, `app/src/c/release_notes.c:57-67` |
| 手机直发文本指令 | 收到 `WATCH_PROMPT` 或 `PROMPT` 字符串时直接打开 `SessionWindow` 执行 | `app/src/c/assistant.c:110-118` |
| PKJS 启动流程 | `ready` 事件中：检测 `window.cobble` 发警告 → `pypkjs` 分流到模拟器脚本 → `main()` 恢复残留勿扰、刷新/清理定位、`stt.init()`、记录 `app_start`、下发 `{STT_ENABLED, BACKLIGHT_MODE, REC_BACKLIGHT_COLOR}` | `app/src/pkjs/index.js:176-189,319-349` |

### 1.2 双主窗与 5 频道交互

#### A. 待机主页 `RootWindow`（`app/src/c/root_window.c`，1,553 LOC）
- **5 个循环切换频道**（`UP`/`DOWN` 单击或触屏左右边缘 `<46px`/`>w-46px` 轻触切换，伴 15 ms 机械棘轮震动；`SELECT` 单击或中央区域轻触进入）：
  1. `CH-01` 闹钟管理（`ALARMS`）→ 打开 `alarm_menu_window_push(false)`；副行展示 `ALM · <时间>`（注意：现版误读系统 `alarm_service_peek_next` 而非 Mica 本地闹钟，见 §3.2）。
  2. `CH-02` 计时器（`TIMERS`）→ 打开 `alarm_menu_window_push(true)`（1 Hz 实时倒计时列表）。
  3. `CH-03` 日程提醒（`REMINDERS`）→ 打开 `reminders_menu_push()`（向手机拉取 Rebble Timeline 提醒列表）。
  4. `CH-04` 今日简报（`DAILY BRIEF`）→ 打开 `session_window_push(0, "今日简报" / "Daily brief")`。
  5. `CH-05` 更多菜单（`MORE MENU`）→ 打开 `root_menu_window_push()`（8 项：闹钟、计时器、提醒、今日简报、用量/配额、关于、法律信息、连接测试 `AI_TEST_REQUEST`）。
- **原地对讲机 PTT 录音（不切页面）**：
  - 长按 `SELECT`（350 ms）触发实时 STT 探针（发送 `QUIET_START=0`，1200 ms 超时等待手机回复 `QUIET_READY` + 最新 `STT_ENABLED`）。
  - 若手机未配置 STT：直接推入 `SessionWindow` 走系统听写。
  - 若手机已配置 STT：原地进入 `VoiceRecording`（15 s 上限、`SELECT` 结束、`BACK` 取消发 `STT_CANCEL=1`），结束后原地进入 `VoiceTranscribing`（30 s 超时，180 ms 双格来回扫描），拿到非空 `STT_RESULT` 后经 1 ms 延迟推入 `SessionWindow` 发起对话；空结果或超时显示 2.5 s 顶部副行提示并短震。
- **待机自动返回表盘**：`VoiceIdle` 状态下启动 `IDLE_EXIT_TIMEOUT` 定时器（默认 30 s，可选 `0/15/20/30/60`），到期执行 `window_stack_pop_all(false)`。

#### B. 会话窗口 `SessionWindow`（`app/src/c/converse/session_window.c`，2,873 LOC）
- **布局与滚动**：系统 `StatusBarLayer` + 22 px 对讲机顶栏（`RX BUSY`/`CH-LOG` + `438.500 MHz`）+ `ScrollLayer`（带上下 `ContentIndicator`、150 ms 合并动画自动跟随但不滚过用户提问末尾）+ 31 px 底栏（`短按说话 · 上下翻页`）。支持原生触控拖拽与 5 采样速度惯性滚动（150–350 ms EaseOut）。
- **多轮交互**：
  - 空闲短按 `SELECT`：发起追问语音（开启勿扰 + 实时 STT 探针；STT 模式下全屏切换为对讲机录制面板，未配 STT 或出错回退系统 `DictationSession`）。
  - 空闲长按 `SELECT`：弹出 `ActionMenu`（`是的`/`不是`/错误时重试上条/分隔线/`语音输入...`）。
  - 澄清选择器（`CLARIFY_WIDGET`）：2–4 个选项，上下键切换、`SELECT` 确认（选「语音输入」转录音，其余提交答案文本）。
  - 耗时 ≥ 5 s 返回的回复触发轻微触觉反馈。
- **会话富卡片（Segments & Widgets）**：
  - 文本对话段：`[TX]` 白色圆角用户卡片 + `[RX] MICA` 2 px 黑竖线助手回复（`message_layer.c`）。
  - 状态/动作条：黄/红/浅蓝左色条 + PDC 图标（Thought / Error / Alarm / Timer / Reminder / Settings，`info_layer.c`）。
  - 天气卡片：当前天气、单日预报、三日预报（8 种 PDC 天气图标 + Open-Meteo 署名，`weather_*.c`）。
  - 计时器卡片：1 Hz 实时倒计时（`widgets/timer.c`）。
  - 高亮数字卡片：LECO 32/26/20 自适应缩放（`widgets/number.c`）。
  - OpenStreetMap 地图卡片：分片接收 PBI/PNG 图片 + 位置蓝点 + OSM 署名（`widgets/map.c` + `image_manager.c`）。
  - 思考指示条：`[RX]` 8 格来回扫描动画（`thinking_layer.c`）。

### 1.3 手表麦克风 STT 全链路与系统听写回退

| 阶段 | 代码行为与参数 | 代码依据 |
|---|---|---|
| 触发前防震与探针 | 长按 `SELECT` 发 `QUIET_START=0`（或会话页带勿扰 `QUIET_START=1`）；35 ms PTT 震动在开麦前触发，被 160 ms 预热消隐完全吸收 | `root_window.c:766-825`, `session_window.c:1634-1695` |
| 主通路（Plan B：本地 IMA-ADPCM） | `mic_capture_start()` 16 kHz PCM → 跳过前 8 回调（160 ms MEMS 预热）→ 40 Hz DC 阻断 + +12 dB 增益 → 364 Hz 高通人声专用电平表（0..255 本地回传驱动 S-Meter 与背光呼吸）→ 2:1 降采样至 8 kHz 4-bit IMA-ADPCM → 640 B 载荷 + 5 B 包头（`[seq:u16LE, pred:i16LE, idx:u8]`）→ 6–16 槽环形队列（满载固定在途头槽不覆写）→ 串行可靠 AppMessage（`STT_CAP_START=8000` / `STT_CAP_DATA` / `STT_CAP_END`，携带 `STT_ROUND`） | `app/src/c/util/mic_adpcm.c:8-642` |
| 备用通路（SDK `mic_stream`） | 若 `mic_adpcm_start` 失败，上报 `STT_STOP_REASON = 200 + cap_res` 并回退 `mic_stream_to_phone_start()`（16 kHz PCM16LE，上限 16 s / 512 KB，手机端按 260 ms 节流回传 `STT_LEVEL`，静默 3 s 自动发 `STT_END`） | `root_window.c:838-852`, `app/src/pkjs/agent/stt.js:47-61,907-985,1052-1167` |
| 终极回退（系统听写） | 若未配 STT、`mic_stream` 也失败、或会话页收到 `STT_FALLBACK` / 超时 / 空转写，回退 Pebble 原生 `DictationSession`（支持被通知打断后最多 3 次自动重启） | `session_window.c:517-531,629-647,2640-2720` |
| 手机端音频后处理（v0.3.17） | 时长 <50 ms 或 `speechChunks === 0` 直接回 `STT_FALLBACK`；`trimExcessSilence()` 保护 <7 分片短句（跳过裁剪）、保留句内停顿、首尾各留 2 分片（~320 ms）保护带；`normalizePcmChunks()` 柔和线性 AGC（目标峰值 22000，最大增益 10×，底噪上限 -28 dBFS）→ 封装 16-bit PCM WAV | `app/src/pkjs/agent/stt.js:800-872,1237-1377` |
| 云端转写与重试 | 4 预设 + 自定义：`siliconflow`（`FunAudioLLM/SenseVoiceSmall`）、`groq`（`whisper-large-v3`）、`openai`（`gpt-4o-mini-transcribe`）、`gemini`（`gemini-3.1-flash-lite`，仅 `LLM_PROVIDER=gemini` 时复用 Key）、`custom`。Whisper 走手写 `multipart/form-data`（带 `language` 与 `prompt` 热词）；Gemini 走 base64 内联 WAV（`temperature: 0`）。12 s JS 看门狗 + 网络/超时/5xx 自动重试 1 次（间隔 800 ms）+ 轮次/代际防串台校验 | `app/src/pkjs/config.js:147-218`, `app/src/pkjs/agent/stt.js:348-713,1385-1410` |

### 1.4 AI 服务商、预设与工具循环

- **运行时路由器（`agent/runtime_router.js`）**：支持 `companionless`（默认）、`automatic`（等 5 s 看是否有 Android Companion 心跳）、`android`。命中 `watchTools.shouldExpose` 时强制走 `companionless`。
- **多 Provider 门面（`agent/providers/index.js`）**：
  1. **Google Gemini（`agent/gemini.js`）**：默认 `gemini-3.1-flash-lite`（自动迁移旧值 `gemini-3.5-flash`），候选降级 `['gemini-3.1-flash-lite', 'gemini-2.5-flash']`，45 s 超时，`maxOutputTokens: 2048`，支持 Google Search Grounding；含遗留 `v1beta/interactions` 400 降级路径与纯文本泄露澄清调用正则抓取。
  2. **OpenAI 兼容（`agent/providers/openai_compat.js`）**：60 s 超时，`/chat/completions`，`o1/o3/o4/gpt-5` 自动用 `max_completion_tokens: 2048` 其余 `max_tokens: 2048`。**9 个兼容预设**：
     - `deepseek`（`https://api.deepseek.com/v1` / `deepseek-chat`，默认）
     - `openai`（`https://api.openai.com/v1` / `gpt-4o-mini`）
     - `kimi`（`https://api.moonshot.cn/v1` / `moonshot-v1-8k`）
     - `kimicoding`（`https://api.kimi.com/coding/v1` / `kimi-for-coding`）
     - `qwen`（`https://dashscope.aliyuncs.com/compatible-mode/v1` / `qwen-plus`）
     - `openrouter`（`https://openrouter.ai/api/v1` / `openai/gpt-4o-mini`）
     - `ollama`（本机模板 `http://<IP>:11434/v1` / `llama3.1`）
     - `lmstudio`（本机模板 `http://<IP>:1234/v1` / `local-model`）
     - `custom`（自定义地址与模型）
  3. **Anthropic Claude（`agent/providers/anthropic.js`）**：默认 `claude-sonnet-4-5`，60 s 超时，`/v1/messages`，`anthropic-version: 2023-06-01`，`max_tokens: 2048`，支持合并并行 `tool_result`。
- **Agent 工具循环（`agent/companionless.js`）**：
  - 携带本地对话历史（最多 20 线程 × 6 轮，`agent/local_history.js`）、当前本地时间/时区、GPS 坐标（若启用且 ≤30 分钟且精度 ≤25 km）、用户记忆（`USER_PROFILE_CONTEXT`，≤1200 字）、语言与单位偏好。
  - 暴露工具集：**UI 工具 3 个**（`ask_clarifying_question`、`show_openstreetmap_map`、`get_weather`）+ **手表工具 10 个**（`set/get/delete_alarm`、`set/get/delete_timer`、`set/get/delete_reminder`、`update_settings`）+ **条件暴露个人记忆工具 3 个**（`get/remember/forget_billy_user_*`）。
  - 最多 **3 轮**工具调用，第 4 轮剥离 `tools` 强制收口；若 `ask_clarifying_question` 返回 `{stop_for_user: true}` 则立即终止循环。
  - 最终文本经 `formatting.forWatch()` 剥离 Markdown，按 80 字符（UTF-16 代理对安全）分片推送 `CHAT` → `CHAT_DONE` → `CLOSE_WAS_CLEAN`。

### 1.5 完整本地意图层（零 LLM 延迟直通）

入口 `localActions.tryHandle(data)`（`app/src/pkjs/agent/local_actions.js:630-690`）调用 `localIntents.parse(prompt, now)`（`app/src/pkjs/agent/local_intents.js:560-601`）。

- **v0.3.18 复合指令拆分（`local_intents.js:538-600`）**：按中英文标点、多动作连词（`然后再|然后|接着|并且|顺便|顺带|再帮我|再给我|并帮我|并给我|以及再|同时`）及无逗号“宾语后接新动词”边界拆分子句；若拆出 ≥2 条且**全部**命中非 `coach` 本地意图，返回 `{kind: 'compound', intents}`，顺序逐项执行、互不阻断、编号汇总回复并拼接 TTS；若任一子句未命中或为 `coach`，整体透传给 AI（Prompt 第 84 行同样要求 AI 多意图互不阻断）。
- **单意图匹配优先级与规则（`local_intents.js:270-576`）**：

| 优先级 | 意图 `kind` | 触发语法（中文为主；仅 `coach` 含英文） | 执行动作与回执 |
|---:|---|---|---|
| 1 | `plugin` | **找手机**（`找手机/响铃/手机在哪` → `ring`；`别响了/停止响铃` → `stop`，插件 `...0008`）；**音乐**（`下一首/切歌`、`上一首`、`播放/暂停音乐`，插件 `...0003`） | 直接 `Pebble.invokeAction` 调用系统插件，返回简短中文回执 |
| 2 | `cancel` | 取消/删除/关闭/停掉 + 番茄钟 / 计时器（单或全）/ 闹钟（单或全，含 `dayExplicit` 标志，无日期且时间已过顺延明天）/ 全部；**不含 `提醒`**（走 AI），拒绝含 >1 个时间点的句子 | 计时器/闹钟调用手表 `CANCEL_ALARM_*`；**v0.3.18 兜底**：按秒精确取消返回 `-4` 时自动拉取手表闹钟列表按时分模糊匹配（同日优先，无显式日期可跨日）后按精确时间戳删除 |
| 3 | `list` | 查看/列出/有哪些/还有几个 + 闹钟 / 计时器 / 二者 | 查询手表 `GET_ALARM_OR_TIMER`，格式化时间/倒计时/重复周期 |
| 4 | `pomodoro` | `番茄钟/番茄计时/专注计时`（排除解释性问句），可选时长默认 25 分钟 | 设手表计时器，标题 `番茄钟` / `Pomodoro`，可选 TTS 播报 |
| 5 | `alarm`（延时提醒） | `X分钟/小时/秒后 + 提醒我 + 事项` | 转为手表响铃闹钟（`delayedSeconds`），可选 TTS |
| 6 | `reminder` | 显式 `提醒我/提醒一下` + 单次时钟时间（排除 `闹钟/起床`/重复词） | 写 Rebble Timeline Pin + 本地列表，可选 TTS |
| 7 | `timer` | 倒计时/计时/定时 + 时长（支持中文数字、`半`、小时/分/秒组合） | 设手表计时器，可选 TTS |
| 8 | `alarm` | 时钟表达式（`每天/工作日/(下)周X/每周X/今天/明天/后天` + `X点半/一刻/三刻/X点Y分/HH:MM` + `凌晨/中午/下午/晚上`），拒绝 >1 个时间点 | 设手表单次或按周重复闹钟（`repeat_days` 7-bit 掩码），可选 TTS |
| 9 | `weather` | 去除 `WEATHER_LOCAL_TOKENS`（今天/明天/气温/下雨/穿衣等）后**剩余 0 字符**（带城市名自动放行给 AI `get_weather`） | `local_weather.js` 查 Open-Meteo 3 天预报（按 ~1 km GPS 网格 + 单位缓存 30 分钟），模板输出 |
| 10 | `coach` | `今日简报/健康简报/daily brief/health brief`（`brief: true`），或个人健康指标问答（步数/睡眠/心率/运动等，排除泛科普医疗问句） | `coach.js` 发 `HEALTH_REQUEST=1`（3 s 超时）采手表 10 项 `HealthService` 指标，拼装诚实数据块后自动转入 AI `session.run()` 生成简报或建议 |

### 1.6 手表硬件能力与辅助功能

- **本地闹钟与计时器引擎（`alarms/manager.c`）**：最多 8 条（`MAX_ALARMS=8`），名称上限 31 B，使用 `wakeup_schedule()` 持久化唤醒，双写计数防崩溃损坏，支持周重复位图（`bit0=周一..bit6=周日`），响铃窗口支持 5 种自定义 `.vibe` 震动曲线（10 分钟上限）、贪睡（计时器 1 分钟 / 闹钟 10 分钟）与关闭。
- **健康快照（`health/health_snapshot.c`）**：采集 10 项指标（今日步数、睡眠总分钟、深睡分钟、静息心率、当前心率、活跃分钟、步行距离、近 7 天 ≥10 分钟锻炼次数/最近距今分钟/最近时长），不可用返回 `-1`。
- **实验性扬声器 TTS 播报（`agent/tts.js` + `util/speaker_audio.c`）**：本地创建闹钟/计时器/提醒成功后，若配置了 `TTS_BASE_URL`，请求 `/audio/speech`（≤80 字，12 s 超时），手机端降采样至 8 kHz 8-bit 单声道 PCM（≤3 s / 24 KB），以 640 B / 25 ms 节流经 `AUDIO_OUT_START/CHUNK/END` 流式推送至手表扬声器播放（静音时跳过，3 s 空闲自动关流）。
- **背光管理（`settings/settings.c:95-215`）**：
  - 3 种模式：`1` 常亮（默认）、`2` 跟随系统、`3` 关闭。
  - 7 种 RGB888 颜色（`PBL_RGB_BACKLIGHT`）：`3` 琥珀（默认）、`1` 红、`2` 绿、`4` 白、`5` 青、`6` 蓝、`7` 紫。
  - 录音期间（模式非关闭时）按实时人声包络呼吸调制亮度（96..255），App 失焦自动释放、退出重置系统背光色。
- **听写自动勿扰（`lib/quiet.js`）**：通过手表系统设置插件 `00000000-0000-0000-0001-000000000006` 开启手动免打扰并隐藏弹窗，原值持久化到 `localStorage['mica_quiet_restore']`，具备 90 s 安全兜底定时器、下次启动自动恢复、5×30 s 失败重试。
- **诊断日志（`agent/diagnostics.js` + `custom_config.js`）**：默认关闭，开启后环形缓冲最近 120 条事件（内存 + `localStorage`），在 Clay 设置页以逃逸文本渲染并提供「刷新诊断日志」与「清空诊断日志」。

### 1.7 全部 Clay 设置项与隐藏键总表

现版 `app/src/pkjs/config.json`（852 LOC）共含 **40 个交互控件**（39 个带 `messageKey` 的设置项 + 1 个按钮），外加 **4 个代码中存在但未出现在 Clay UI 的隐藏/遗留键**。

| 分区 | `messageKey` | Clay `id` | 类型 | 默认值 | 选项/说明 | 同步范围 | 手表 `persist` key |
|---|---|---|---|---|---|---|---|
| 基础 | `UI_LANGUAGE` | `UI_LANGUAGE` | select | `'1'` | `1` 简体中文 / `0` English（下次启动生效） | Watch + JS | `PERSIST_KEY_UI_LANGUAGE` (15) |
| 基础 | `LLM_PROVIDER` | `LLM_PROVIDER` | select | `'gemini'` | `gemini` / `openai` / `claude` | JS | — |
| 基础 | `OPENAI_SERVICE` | `OPENAI_SERVICE` | select | `'deepseek'` | 9 项预设（见 §1.4） | JS | — |
| 基础 | `GEMINI_API_KEY` | `GEMINI_API_KEY` | input | `''` | Gemini API 密钥 | JS | — |
| 基础 | `OPENAI_API_KEY` | `OPENAI_API_KEY` | input | `''` | OpenAI 兼容密钥 | JS | — |
| 基础 | `OPENAI_BASE_URL` | `OPENAI_BASE_URL` | input | `''` | 自定义/本机端点必填 | JS | — |
| 基础 | `OPENAI_MODEL` | `OPENAI_MODEL` | input | `'deepseek-chat'` | OpenAI 兼容模型名 | JS | — |
| 基础 | `CLAUDE_API_KEY` | `CLAUDE_API_KEY` | input | `''` | Claude API 密钥 | JS | — |
| 基础 | `STT_PROVIDER` | `STT_PROVIDER` | select | `'custom'` | `siliconflow`/`groq`/`openai`/`gemini`/`custom` | JS | — |
| 基础 | `STT_API_KEY` | `STT_API_KEY` | input | `''` | STT API 密钥 | JS | — |
| 基础 | `BACKLIGHT_MODE` | `BACKLIGHT_MODE` | select | `'1'` | `1` 常亮 / `2` 跟随系统 / `3` 关闭 | Watch | `PERSIST_KEY_BACKLIGHT_MODE` (23) |
| 基础 | `REC_BACKLIGHT_COLOR` | `REC_BACKLIGHT_COLOR` | select | `'3'` | `3` 琥珀 / `1` 红 / `2` 绿 / `4` 白 / `5` 青 / `6` 蓝 / `7` 紫 | Watch | `PERSIST_KEY_REC_BACKLIGHT_COLOR` (22) |
| 基础 | `SHOW_ADVANCED` | `SHOW_ADVANCED` | toggle | `false` | 控制展开下方高级项 | JS (UI) | — |
| 高级 | `ASSISTANT_RUNTIME` | `ASSISTANT_RUNTIME` | select | `'companionless'` | `automatic` / `companionless` / `android`（Billy 遗产） | Watch + JS | `PERSIST_KEY_ASSISTANT_RUNTIME` (14) |
| 高级 | `GEMINI_MODEL` | `GEMINI_MODEL` | input | `'gemini-3.1-flash-lite'` | Gemini 模型名 | JS | — |
| 高级 | `CLAUDE_MODEL` | `CLAUDE_MODEL` | input | `'claude-sonnet-4-5'` | Claude 模型名 | JS | — |
| 高级 | `GEMINI_MONTHLY_BUDGET_USD` | `GEMINI_MONTHLY_BUDGET_USD` | input | `'10'` | Gemini 月预算 USD（Billy 遗产） | JS | — |
| 高级 | `USER_PROFILE_CONTEXT` | `USER_PROFILE_CONTEXT` | input | `''` | 助手记忆（上限 1200 字） | JS | — |
| 高级 | `STT_BASE_URL` | `STT_BASE_URL` | input | `''` | STT 接口地址 | JS | — |
| 高级 | `STT_MODEL` | `STT_MODEL` | input | `'whisper-1'` | STT 模型名 | JS | — |
| 高级 | `STT_LANGUAGE` | `STT_LANGUAGE` | select | `'ui'` | `ui` / `auto` / `zh` / `en` | JS | — |
| 高级 | `STT_PROMPT` | `STT_PROMPT` | input | `''` | 识别热词（可选） | JS | — |
| 高级 | `TTS_BASE_URL` | `TTS_BASE_URL` | input | `''` | TTS 播报地址（试验） | JS | — |
| 高级 | `TTS_API_KEY` | `TTS_API_KEY` | input | `''` | TTS 密钥（空则回退 `STT_API_KEY`） | JS | — |
| 高级 | `TTS_MODEL` | `TTS_MODEL` | input | `'tts-1'` | TTS 模型名 | JS | — |
| 高级 | `TTS_VOICE` | `TTS_VOICE` | input | `'alloy'` | TTS 音色 | JS | — |
| 高级 | `THEME_COLOUR` | `THEME_COLOUR` | select | `'1'` | `1` 薰衣草紫 / `2` 天蓝 / `3` 薄荷绿 / `4` 蜜瓜粉 | Watch | `PERSIST_KEY_THEME_COLOUR` (17) |
| 高级 | `IDLE_EXIT_TIMEOUT` | `IDLE_EXIT_TIMEOUT` | select | `'30'` | `30` / `60` / `20` / `15` / `0`（关闭） | Watch | `PERSIST_KEY_IDLE_EXIT_TIMEOUT` (18) |
| 高级 | `LANGUAGE_CODE` | `languageCode` | select | `'zh_CN'` | 33 项 AI 回复语言 | JS | — |
| 高级 | `UNIT_PREFERENCE` | `unitPreference` | select | `''` | `''` 自动 / `metric` / `imperial` / `uk` / `both` | JS | — |
| 高级 | `ALARM_VIBE_PATTERN` | `ALARM_VIBE_PATTERN` | select | `'5'` | `1` Reveille / `2` Mario / `3` Nudge / `4` Jackhammer / `5` 标准 | Watch | `PERSIST_KEY_ALARM_VIBE_PATTERN` (10) |
| 高级 | `TIMER_VIBE_PATTERN` | `TIMER_VIBE_PATTERN` | select | `'5'` | 同上 5 种 | Watch | `PERSIST_KEY_TIMER_VIBE_PATTERN` (11) |
| 高级 | `QUICK_LAUNCH_BEHAVIOUR` | `QUICK_LAUNCH_BEHAVIOUR` | select | `'1'` | `1` 对话并超时 / `2` 对话常驻 / `3` 打开主页 | Watch | `PERSIST_KEY_QUICK_LAUNCH_BEHAVIOUR` (9) |
| 高级 | `CONFIRM_TRANSCRIPTS` | `CONFIRM_TRANSCRIPTS` | toggle | `false` | 系统听写回复前确认 | Watch | `PERSIST_KEY_CONFIRM_TRANSCRIPTS` (13) |
| 高级 | `QUIET_LISTEN` | `QUIET_LISTEN` | toggle | `true` | 听写时自动勿扰 | Watch + JS | `PERSIST_KEY_QUIET_LISTEN` (19) |
| 高级 | `LOCATION_ENABLED` | `LOCATION_ENABLED` | toggle | `true` | 允许位置访问 | JS（经手表确认同步） | `PERSIST_KEY_LOCATION_ENABLED` (6) |
| 高级 | `DIAGNOSTICS_ENABLED` | `DIAGNOSTICS_ENABLED` | toggle | `false` | 开启诊断日志采集 | JS | — |
| 高级 | `STT_LEVEL_ENABLED` | `STT_LEVEL_ENABLED` | toggle | `true` | 仅控制 `mic_stream` 备用通路低频音量回传 | JS | — |
| 高级 | — | `DIAGNOSTICS_REFRESH` | button | `'刷新诊断日志'` | 仅 UI 刷新日志框 | JS (UI) | — |
| 高级 | `CLEAR_DIAGNOSTICS` | `CLEAR_DIAGNOSTICS` | toggle | `false` | 保存时清空日志并自动复位 | JS | — |
| *隐藏* | `USE_SYSTEM_CJK_FONT` | — | bool | `false` | 仍在 `WATCH_SETTING_KEYS` 和 `settings.c`，UI 已移除 | Watch | `PERSIST_KEY_USE_SYSTEM_CJK_FONT` (16) |
| *隐藏* | `STT_ENABLED` | — | bool | `false` | 手机动态计算的派生态，非用户输入 | Watch | `PERSIST_KEY_STT_ENABLED` (21) |
| *隐藏* | `CLAUDE_BASE_URL` | — | string | `''` | `anthropic.js:19` 读取，无 UI 入口 | JS | — |
| *隐藏* | `NOMINATIM_BASE_URL` / `STATIC_MAP_BASE_URL` | — | string | OSM 默认 | `config.js:126-133` 读取，无 UI 入口 | JS | — |

### 1.8 产品决策项状态（2026-12-04 22:39 jian 拍板更新）

| # | 决策项 | 状态 | 拍板结论与 v0.4.0 架构落点 |
|---:|---|---|---|
| 1 | OpenStreetMap 地图卡片（`show_openstreetmap_map` + `image_manager` + `nominatim`） | **已拍板** | **v0.4.0 砍掉**（手表看地图定位无意义，彻底移除 `image_manager`、`nominatim`、`image_transfer`、`MAP_WIDGET_*` 与 `IMAGE_*` 键） |
| 2 | 日程提醒（`CH-03`）存储与通知方式 | **已拍板** | **双写架构：本地为唯一事实源**（手表本地列表与 `wakeup` 到点提醒完全离线可用），Rebble Timeline 仅做异步镜像同步（推送/删除 Pin 失败静默记录诊断日志，**绝不阻断、绝不弹错打扰用户**） |
| 3 | 实验性 TTS 扬声器播报（`agent/tts.js` + `util/speaker_audio.c`） | **已拍板** | **v0.4.0 砍掉**（移除扬声器流、Clay TTS 项及 `AUDIO_OUT_*` 键） |
| 4 | `consent`、`release_notes`、`quota_window`、`ANDROID_COMPANION` | **已拍板** | **全部删除** |
| 5 | 目标硬件平台 | **已拍板** | **仅做 `emery`**（200×228 彩屏带触控/RGB 背光），彻底清除 `PBL_ROUND` / `PBL_BW` 条件分支 |
| 6 | 本地意图层英文支持 | **已拍板** | 保留中文优先，同时**补齐一小套高频英文短句**（`set timer` / `set alarm` / `cancel` / `list` / `pomodoro` / `weather` / `daily brief` 等） |

---

## 二、Billy / Bobby 遗产图谱

### 2.1 精确代码量账本（`HEAD = 1c9a4ac`）

| 代码分区 | 总文件数 | 总 LOC | Mica 原创 | Billy/Bobby 还在用（含 Mica 魔改） | Billy 产品假设（与 Mica 无关） | 已成死代码 | 遗产/死代码合计占比 |
|---|---:|---:|---:|---:|---:|---:|---:|
| C 手表端（`app/src/c/`） | 107 | 17,143 | 19 文件 / 4,390 LOC (25.6%) | 75 文件 / 11,716 LOC (68.3%)\* | 8 文件 / 757 LOC (4.4%) | 5 文件 / 280 LOC (1.6%) | **74.4%**（纯死代码+无关假设 6.0%） |
| PKJS 逻辑（`app/src/pkjs/*.js`） | 50 | 10,624 | 13 文件 / 5,242 LOC (49.3%) | 26 文件 / 4,665 LOC (43.9%) | 3 文件 / 312 LOC (2.9%) | 8 文件 / 405 LOC (3.8%) | **50.7%**（纯死代码+无关假设 6.7%） |
| PKJS 配置（`config.json`） | 1 | 852 | — | 852 LOC（混合） | — | — | — |
| 单元测试（`test/*.js`） | 11 | 2,287 | 11 文件 / 2,287 LOC | — | — | — | — |
| **合计** | **169** | **30,906** | **11,919 LOC** | **17,233 LOC** | **1,069 LOC** | **685 LOC** | **业务代码中 65.3% 仍背负 Billy/Bobby 骨架** |

> \* 注：`session_window.c`（2,873 LOC）属于典型混合体——底层骨架、协议状态与大部分数据结构源自 Bobby/Billy，但其中约 1,400–1,600 LOC 为 Mica 后续叠加上去的对讲机 UI、触控惯性、勿扰与 STT 逻辑（且含约 300 LOC 已不可达的旧舞台死代码）。若把各文件内部已不可达的死分支（`message_layer.c:360-504` 145 LOC、`session_window.c` 死层 ~250 LOC、`face_layer.c` 死动画 ~150 LOC、`gemini.js` `v1beta/interactions` ~200 LOC、`session.js` 死帧分支 ~60 LOC 等）一并计入，实际死代码超过 **1,500+ LOC**。

### 2.2 逐模块遗产分类清单

#### A. 已成死代码（可直接剔除）

| 端 | 模块/文件 | LOC | 证明（无调用者 / 不可达） |
|---|---|---:|---|
| C | `util/perimeter.h` | 75 | Pebble Round 固件私有结构体，全仓 0 `#include` |
| C | `util/vector_layer.c/.h` | 102 | 仅被不可达的 `result_window_push()` 调用；`alarm_menu.c`/`reminders_menu.c` 仅剩无用 `#include` |
| C | `menus/prompt_menu.c/.h` | 103 | `prompt_menu_push()` 全仓 0 调用（早期示例提示词菜单） |
| C | *文件内死代码段* | ~550 | `message_layer.c:360-504`（`rich_content` 恒假）；`session_window.c:441-472,2260-2325`（`stage_face_layer`/`mic_banner_layer`/`button_bitmap` 恒隐藏）；`result_window.c:49-71`；`face_layer.c:410-462`；`conversation_manager.c:622-627`；`sdk.c:61,133`；`i18n.c` 8 个未用词条；`package.json` 10+ 未引用资源（`QUESTION_ICON`/`DICTATION_ICON`/`MORE_ICON`/`SAMPLE_PROMPTS*`/`SENT_IMAGE`/`CHANGELOG_1_4`/`LICENSE_*`） |
| PKJS | `urls.js` & `urls_override.js` | 46 | 指向 `wss://bobby-api.rebble.io/query` 与 `/quota`，全仓 **0 调用** |
| PKJS | `features.js` | 18 | 仅被死代码 `widgets/index.js:21` 引用 |
| PKJS | `widgets/{index,highlights,map,timer,weather}.js` | 341 | Bobby 时代解析 `<<!!WIDGET:...!!>>` 的帧解码器；Mica 的 `companionless.js` 与 `local_actions.js` 从不发送 `'c'` 帧，完全不可达（仅在 `test_regressions.js` 被单测） |

#### B. Billy 产品假设（与 Mica 产品定位无关）

| 端 | 模块/文件 | LOC | Billy 原始假设与问题 |
|---|---|---:|---|
| C | `consent/consent.c/.h` | 354 | 3 阶段滚到底同意向导（`STAGE_GEMINI_CONSENT` + Billy v1.1 迁移），源于 Billy 托管云服务/商业合规；Mica 使用用户自填 API Key |
| C | `release_notes.c/.h` | 117 | 硬编码 `CHANGELOG_1_5`（文案仍介绍已删除的反馈页、示例提示词和 Android Companion） |
| C | `menus/quota_window.c/.h` + `usage_layer.c/.h` | 286 | 源于 Bobby 付费订阅配额条（`STR_NO_SUBSCRIPTION`、`QUOTA_HAS_SUBSCRIPTION`）；被硬改成 Gemini Flash-Lite 美元估算，英文回退文案，对 DeepSeek/Claude/OpenAI 完全失真 |
| PKJS | `quota.js` + `agent/usage.js` | 181 | 硬编码 Flash-Lite `$0.25/$1.50` 与搜索 `$14/1k` 单价，且把所有 Provider 的 token 混记进同一个 `billy-gemini-usage-v1` 桶 |
| PKJS | `agent/runtime_router.js` | 131 | 协调 `companionless` 与 Billy Google Workspace `Android Companion`（`com.tombo.billyassistant.companion`、`ANDROID_COMPANION_READY` 心跳与 5 s 等待）；Mica 无 Android 伴侣 App |
| C+PKJS | *跨文件残余* | — | `assistant.c:52-109` Android 心跳重试转发；`root_window.c:89,198,1156,1311` `COBBLE_WARNING`；`prompt.js:75,86` 提及 Gmail/Drive/Docs/off-watch artifact |

#### C. Billy / Bobby 遗产仍在用（需重写脱钩）

| 端 | 模块 | 核心职责 | 需剥离的遗产包袱 |
|---|---|---|---|
| C | `assistant.c`, `settings/settings.c`, `version/version.c`, `util/persist_keys.h` | 启动、持久化设置、版本 | `BOBBY_LOG`、`ASSISTANT_RUNTIME`、未缓存 `persist`、无 `deinit` |
| C | `alarms/manager.c`, `alarms/alarm_window.c`, `vibes/*` | 闹钟/计时器唤醒与响铃 | 动态堆数组、DST 漂移、`bobby_status_bar_*` |
| C | `converse/{session_window,conversation,conversation_manager}.c`, `segments/*` | 对话状态机、流式渲染与卡片 | 2,873 LOC 巨无霸、单例多窗冲突、`BILLY_CLARIFICATION_ANSWER`、`action_menu_crimes.c` ABI 黑魔法 |
| C | `image_manager/*`, `menus/{root,alarm,reminders,about,legal}_menu/window.c`, `util/{formatted_text_layer,result_window,style,strings,time,logging.h,debug_state.h,memory/*}` | 图传、菜单、文本/内存工具 | `bmalloc` ARM `lr` 寄存器 hack、`b*_create` 猜测大小预分配、`BOBBY_LOG`、多处硬编码英文与复制粘贴 header |
| PKJS | `index.js`, `config.js`, `session.js`, `location.js`, `reminders.js`, `lib/{message_queue,image_transfer,reminders}.js` | 入口、配置、队列、定位、提醒 | 假 WebSocket shim、`'c'/'f'/'a'` 死帧、`billy_reminders`、`oldLon/oldLat` 键名、队列乱序 |
| PKJS | `actions/{index,alarms,reminders,settings,timeline}.js` | 动作分发与 Timeline | 沿用 WebSocket 假壳（`ws.send(JSON.stringify(...))`）、无请求 ID 关联 |
| PKJS | `agent/{companionless,gemini,prompt,profile_tools,local_history,ui_tools,watch_tools,weather_tool,osm_map_tool,formatting}.js` | AI 循环、Gemini、工具集 | `*_billy_user_*` 工具名、`billy-local-thread:*`、`v1beta/interactions` 历史包袱、大量重复工具 schema/XHR 样板 |
| PKJS | `emulator/*` | `pypkjs` 模拟器桩 | 与 `index.js` 复制粘贴 `evalSttEnabled`、缺失 `localActions` 与 `AI_TEST_REQUEST` |

#### D. Mica 原创模块（逻辑保留、结构重构）
- **C 端**：`root_window.c`（保留待机 LCD UI，抽离语音引擎）、`util/mic_adpcm.c`（ADPCM 音频链）、`health/health_snapshot.c`、`util/speaker_audio.c`、`util/fonts.c`、`util/i18n.c`、`util/transition.c`、`util/thinking_layer.c`、`util/face_layer.c`（现仅用于两处空状态，可在新设计中决定去留）。
- **PKJS 端**：`agent/stt.js`（需拆分为 5–6 个干净子模块）、`agent/local_intents.js`、`agent/local_actions.js`、`agent/local_weather.js`、`agent/coach.js`、`agent/tts.js`、`agent/diagnostics.js`、`agent/providers/{index,openai_compat,anthropic}.js`、`lib/nominatim.js`、`lib/quiet.js`、`custom_config.js`。

### 2.3 全部 `billy` 出现位置逐条清单（共 22 处，分布于 20 行）

> 其中 `app/src/` 内精确命中 **16 处**（14 行，因 `prompt.js:79` 单行包含 3 个工具名），`app/package.json` 命中 **2 处**，`app/resources/` 命中 **4 处**。

| # | 文件与行号 | 原文片段 | 归类 |
|---:|---|---|---|
| 1 | `app/src/c/converse/session_window.c:1503` | `snprintf(answer, len, "BILLY_CLARIFICATION_ANSWER\ncontext=%s\nquestion=%s\nanswer=%s", ...)` | 澄清回传协议魔术头 |
| 2 | `app/src/pkjs/agent/local_history.js:18` | `var PREFIX = 'billy-local-thread:';` | `localStorage` 键前缀 |
| 3 | `app/src/pkjs/agent/local_history.js:19` | `var INDEX_KEY = 'billy-local-threads-index';` | `localStorage` 索引键 |
| 4 | `app/src/pkjs/agent/profile_tools.js:69` | `name: 'get_billy_user_profile',` | AI 工具声明 |
| 5 | `app/src/pkjs/agent/profile_tools.js:75` | `name: 'remember_billy_user_fact',` | AI 工具声明 |
| 6 | `app/src/pkjs/agent/profile_tools.js:83` | `name: 'forget_billy_user_fact',` | AI 工具声明 |
| 7 | `app/src/pkjs/agent/profile_tools.js:107` | `if (call.name === 'get_billy_user_profile') {` | AI 工具路由 |
| 8 | `app/src/pkjs/agent/profile_tools.js:115` | `if (call.name === 'remember_billy_user_fact') {` | AI 工具路由 |
| 9 | `app/src/pkjs/agent/profile_tools.js:129` | `if (call.name === 'forget_billy_user_fact') {` | AI 工具路由 |
| 10–12 | `app/src/pkjs/agent/prompt.js:79` | `...call get_billy_user_profile. ... call remember_billy_user_fact. ... call forget_billy_user_fact.`（单行 3 处） | System Prompt |
| 13 | `app/src/pkjs/agent/providers/openai_compat.js:20` | `* Apache 2.0 (same as upstream Bobby/Billy).` | 许可证注释 |
| 14 | `app/src/pkjs/agent/usage.js:6` | `var STORAGE_KEY = 'billy-gemini-usage-v1';` | `localStorage` 键 |
| 15 | `app/src/pkjs/lib/reminders.js:20` | `var REMINDERS_STORAGE_KEY = 'billy_reminders';` | `localStorage` 键 |
| 16 | `app/src/pkjs/lib/reminders.js:76` | `var reminderId = "billy-reminder-" + Math.random();` | Timeline Pin ID 前缀 |
| 17 | `app/package.json:67` | `"url": "https://github.com/tombolger/Billy"` | `companionApp.android` 清单 |
| 18 | `app/package.json:70` | `"package": "com.tombo.billyassistant.companion"` | `companionApp.android` 包名 |
| 19 | `app/resources/text/about.txt:13` | `Based on Billy by Thomas Bolger and Bobby / Tiny Assistant...` | 英文关于文案 |
| 20 | `app/resources/text/legal.txt:23` | `Mica is based on Billy and Bobby / Tiny Assistant...` | 英文法律声明 |
| 21 | `app/resources/text/zh/about.txt:12` | `基于 Thomas Bolger 的 Billy，以及 Rebble 和 Pebble 社区的 Bobby / Tiny Assistant...` | 中文关于文案 |
| 22 | `app/resources/text/zh/legal.txt:19` | `Mica 基于 Billy 和 Bobby / Tiny Assistant...` | 中文法律声明 |

### 2.4 `bobby` 遗产分布摘要（36 文件，共 211 处）

- **高频集中点**：`BOBBY_LOG` / `BOBBY_DEBUG_LEVEL` 宏（`util/logging.h`、`util/debug_state.h` 及 C 端 20+ 文件，占约 185 处，其中 `session_window.c` 34 处、`alarms/manager.c` 30 处、`image_manager.c` 19 处、`conversation_manager.c` 17 处、`conversation.c` 14 处）。
- **样式与结构体命名**：`bobby_status_bar_config` / `bobby_status_bar_result_pane_config`（`util/style.c/.h`、`alarm_window.c`、`about_window.c`、`legal_window.c`）；`bobby_image`（`about_window.c`）；`CreditsWindowData` / `#ifndef CREDITS_H`（`legal_window.c`）。
- **死端点**：`wss://bobby-api.rebble.io/query`、`https://bobby-api.rebble.io/quota`（`urls.js:18-19`）。

---

## 三、缺陷与技术债务目录

### 3.1 高危故障区（P0：崩溃 / 内存破坏 / 死循环 / 音频状态撕裂）

| ID | 端 | 缺陷描述 | 精确位置 |
|---|---|---|---|
| **D-01** | C | **`pebble-events` 遍历中 `unsubscribe` 风险**：`mic_adpcm` 在 `outbox_sent`/`outbox_failed` 回调内部直接调 `prv_cleanup_resources()` 退订句柄；`consent` 在 inbox 回调内直接退订。`root_window.c:1373` 已专门注释此举会破坏 `pebble-events` 链表遍历 | `app/src/c/util/mic_adpcm.c:131-138,532,553,559`<br>`app/src/c/consent/consent.c:308-311` |
| **D-02** | C | **`ThinkingLayer` 退场动画 Use-After-Free**：`session_window` 调用 `thinking_layer_dismiss()` 后立即将指针置 `NULL`；若 120 ms 内退出窗口，父 `scroll_layer` 已销毁但动画回调仍对失效父层调 `layer_mark_dirty` / `layer_remove_from_parent` | `app/src/c/converse/session_window.c:351,1114-1115`<br>`app/src/c/util/thinking_layer.c:216-238` |
| **D-03** | C | **`mic_adpcm` 同步发送失败无限死循环重试**：`app_message_outbox_begin()` 或 `send()` 同步报错（如蓝牙断开）时调用 `prv_schedule_tx(35)` 却不递增 `tx_retries`（仅异步失败回调递增），永久 35 ms 空转耗电 | `app/src/c/util/mic_adpcm.c:462-500,550` |
| **D-04** | C | **多窗单例碰撞与误注销回调**：`WATCH_PROMPT` 可在已有 `SessionWindow` 上再推一个新 `SessionWindow`，两个 `ConversationManager` 同时订阅 AppMessage 重复消费同一 `CHAT`；且 `memory_pressure_unregister_callback` 只比函数指针不比 `context`，关顶窗会注销底窗的 OOM 保护；全局 `s_active_session_window` 与绘制回调读错实例 | `app/src/c/assistant.c:118`<br>`app/src/c/converse/conversation_manager.c:86,102-115`<br>`app/src/c/util/memory/pressure.c:74-88`<br>`app/src/c/converse/session_window.c:267,1878,2025` |
| **D-05** | C | **固件私有结构体偏移强写黑魔法**：`action_menu_crimes.c` 将不透明 `ActionMenuLevel*` 强转并写入偏移 `+12` 字节，任何固件 ABI 变化即静默内存破坏 | `app/src/c/util/action_menu_crimes.c:20-28` |
| **D-06** | C | **未校验 `Tuple` 类型与字节长度直接解引用**：多处不检查 `type`/`length` 即读 `int32`/`int8`/`cstring`，1 字节 `uint8` 读成 `int32` 会越界读相邻内存；`STT_ROUND` 以 `TUPLE_UINT` 到达时轮次校验被静默绕过 | `app/src/c/util/speaker_audio.c:83-84`<br>`app/src/c/root_window.c:1312,1342`<br>`app/src/c/converse/session_window.c:1747`<br>`app/src/c/converse/conversation_manager.c:292-407`<br>`app/src/c/settings/settings.c:340,343,373`<br>`app/src/c/menus/reminders_menu.c:280-311` |
| **D-07** | C | **先解引用再判空**：9 处定时器回调先执行 `ptr->timer = NULL` 后再 `if (!ptr) return` | `app/src/c/root_window.c:371,414,484,561,646,663,756`<br>`app/src/c/converse/session_window.c:1949,2359` |
| **D-08** | C | **过渡动画未在窗口卸载时取消**：`legal_window` 与 `release_notes` 销毁窗口时未调用 `mica_transition_cancel_for_window()` | `app/src/c/menus/legal_window.c:83-91`<br>`app/src/c/release_notes.c:92-99` |
| **D-09** | PKJS | **AppMessage 队列乱序 + 多处绕过队列直发冲突**：`message_queue` 并发上限 6，重试时 `unshift` 会导致先发包晚于后发包到达（打乱 `CHAT`/`IMAGE_CHUNK` 顺序）；`pump()` 用 `if` 而非 `while`；`sendAppMessage` 同步抛异常无限递归无退避；`stt.js`/`tts.js` 直接调 `Pebble.sendAppMessage` 绕过队列与 `CHAT_DONE` 抢通道 | `app/src/pkjs/lib/message_queue.js:88-137`<br>`app/src/pkjs/agent/stt.js:975,1160`<br>`app/src/pkjs/agent/tts.js:142-167` |
| **D-10** | PKJS | **告警/健康请求缺少 `reqId` 关联**：闹钟（2 s 超时）或健康快照（3 s 超时）晚到回包会被下一个排队请求的 `appmessage` 监听器误认领 | `app/src/pkjs/actions/alarms.js:76-132,170-244`<br>`app/src/pkjs/agent/coach.js:36-62` |

### 3.2 音频、配置同步、持久化与业务逻辑缺陷（P1）

| ID | 端 | 缺陷描述 | 精确位置 |
|---|---|---|---|
| **D-11** | C | **音频状态机 + 对讲机面板整段双份拷贝（~840 LOC 重复）**：`root_window.c` 与 `session_window.c` 各维护一套完全平行的 `mic_adpcm`/`mic_stream` 控制、VU 包络/背光呼吸、14 段 S-Meter 渲染和 `STT_*` 收包解析，改一处漏一处是近期音频回归的主根因 | `app/src/c/root_window.c:559-1408`<br>`app/src/c/converse/session_window.c:1737-2822` |
| **D-12** | PKJS | **`stt.js` 取消残留脏状态 + 双模式 VAD 分叉**：`cancel()` 漏置 `s_state.active = false` 且漏清 `cap*` 字段；`stream` 模式先判 `isSpeech` 后更新噪声底且每 260 ms 才更新一次，与 `adpcm` 逐包更新行为不一致 | `app/src/pkjs/agent/stt.js:1143-1166,1541-1545,1574-1601` |
| **D-13** | C | **无内存缓存的 `persist` 热路径闪存读**：录音 85 ms 定时器每帧调 `settings_get_backlight_mode`/`color` 读闪存；每次屏幕重绘读 `use_system_cjk_font` 与 `theme_colour` | `app/src/c/settings/settings.c:87-115,242`<br>`app/src/c/root_window.c:624,958,968`<br>`app/src/c/util/style.c:24` |
| **D-14** | C+PKJS | **配置同步割裂**：手表共 14 个持久化设置，但启动/`WATCH_READY` 仅同步 3 个（`STT_ENABLED`, `BACKLIGHT_MODE`, `REC_BACKLIGHT_COLOR`），其余 11 个仅在 `webviewclosed` 推送；`actions/settings.js:159` 发 JS `boolean` 而非 `1/0`；`messageKeys` 膨胀至 **150 个**（含 30 个仅 JS 使用的设置键也占用了手表 AppMessage 键空间） | `app/src/pkjs/index.js:38-51,113-125,141-152`<br>`app/src/pkjs/actions/settings.js:159-161`<br>`app/package.json`（150 keys） |
| **D-15** | C | **主页 `CH-01` 闹钟副行读错数据源**：调用系统 `alarm_service_peek_next()` 而非 Mica 的 `alarm_manager`，导致用户用 Mica 设的闹钟不显示在 `CH-01` | `app/src/c/root_window.c:1426` |
| **D-16** | C | **重复闹钟夏令时漂移与离线超 7 天永久丢失**：`prv_next_occurrence` 粗暴加 `86400` 秒（跨 DST 偏移 1 小时）且仅循环 8 次，手表关机超过 7 天将计算出过去时间戳导致 `wakeup_schedule` 失败丢弃闹钟；持久化 `names[i]` 未 NUL 终结即调 `strlen` | `app/src/c/alarms/manager.c:246,375-384` |
| **D-17** | C | **追问录音期间长按 `SELECT` 误弹 `ActionMenu`**：只检查 `conversation_is_idle`，未检查 `mic_streaming`/`mic_waiting_stt`/`quiet_pending` | `app/src/c/converse/session_window.c:1522-1530` |
| **D-18** | C | **无限转圈无超时**：`reminders_menu` 与 `quota_window` 发送失败或漏包时 `ThinkingLayer` 永不停止；`reminders_menu` 即使发手机失败也先删本地项；`alarm_manager` 对 `GET_ALARM` 回复无重试、`health_snapshot` 发送失败不重试 | `app/src/c/menus/reminders_menu.c:262-315,394-417`<br>`app/src/c/menus/quota_window.c:108-117`<br>`app/src/c/alarms/manager.c:518-522`<br>`app/src/c/health/health_snapshot.c:132-149` |
| **D-19** | PKJS | **`matchReminder` 标题清洗遗留时段词**：非全局 `.replace()` 导致“明天下午3点提醒我开会”只删了“明天”，标题残留“下午 开会” | `app/src/pkjs/agent/local_intents.js:432` |
| **D-20** | PKJS | **无 `try/catch` 保护的 `localStorage` 访问**：隐私模式 WebView 下 `runtime_router.js:38` 与 `location.js:51-54` 直接抛异常中断流程 | `app/src/pkjs/agent/runtime_router.js:38`<br>`app/src/pkjs/location.js:51-54` |
| **D-21** | PKJS | **图传分片超额与魔术延时竞态**：`image_transfer` 分片 `500 B` 超过队列 `MAX_BYTES_IN_FLIGHT = 400 B`，依赖 `setTimeout(50)` / `setTimeout(120)` 赌时序而非队列顺序 | `app/src/pkjs/lib/image_transfer.js:19,35-51`<br>`app/src/pkjs/agent/osm_map_tool.js:90-105` |
| **D-22** | C | **多处资源泄漏与缺失 `deinit`**：`consent` 创建的 `RootWindow` 游离泄漏；`assistant.c:143-161` 未释放 `memory_pressure`、`alarm_manager`、`health_snapshot`、`s_quiet_inbox_handle`、`haptic_feedback`；`SessionWindow` 每次常驻分配 3 个永不显示的死图层；`mic_adpcm` 永久占 645 B BSS | `app/src/c/consent/consent.c:316-319`<br>`app/src/c/assistant.c:143-161`<br>`app/src/c/converse/session_window.c:441-472`<br>`app/src/c/util/mic_adpcm.c:474` |

### 3.3 结构性债务、代码膨胀与测试盲区（P2）

- **巨无霸文件**：`session_window.c`（2,873 LOC）、`stt.js`（1,640 LOC，单对象 `s_state` 含 45 字段）、`root_window.c`（1,553 LOC）、`local_actions.js`（690 LOC）、`face_layer.c`（684 LOC）、`conversation_manager.c`（650 LOC）、`gemini.js`（648 LOC）、`mic_adpcm.c`（642 LOC）、`alarms/manager.c`（640 LOC）、`local_intents.js`（611 LOC）。
- **大面积复制粘贴**：
  - C 端：36 px 菜单时间头在 3 个菜单复制 3 份（~135 LOC）；`SessionWindow` 与 `RootWindow` 语音/面板重复 ~840 LOC。
  - PKJS 端：`isChinese()` 复制 7 份；XHR 请求/超时/错误样板复制 11 份；OpenAI/STT 预设在 `config.js` 和 `custom_config.js` 各自维护（且数量不一致：6 vs 9）；80 字分片发送复制 2 份；`getPickerOptionMaxChars`、`getUnits`+WMO 天气码表、fake WebSocket `callAction`、`evalSttEnabled`、tool schema helper 均存在多份拷贝。
- **堆抖动与碎片**：`conversation.c:201-217` 8 字节起每次循环内翻倍重分配；`formatted_text_layer.c:132` 每次重绘都 `malloc`/`free`；`session_window.c:1188` 每增 1 段 `+1` 扩容；`alarms/manager.c` 固定最多 8 条却动态重分配指针数组。
- **混乱命名与存储**：`localStorage` 存在 **14 个键、4 种命名风格**（`clay-settings` / `oldLon` / `billy_reminders` / `billy-local-thread:` / `mica_*`）；C 端 `APP_LOG` 绕过 `BOBBY_LOG` 污染生产日志（`settings.c` 7 处）；多处中英文混杂（`info_layer.c:189`、`"Today, "`、`quota_window`）。
- **测试覆盖盲区**：
  - **C 端零自动化单元测试**（0 行 C 单测），全靠真机/模拟器手工测。
  - **PKJS 19 个核心模块零单测**：`index.js`（Clay 过滤与总分发）、`lib/quiet.js`（勿扰状态机与崩溃恢复）、`lib/message_queue.js`（流控/重试/排序）、`agent/companionless.js`（3 轮工具循环）、`agent/prompt.js`、`agent/weather_tool.js`、`agent/ui_tools.js`、`agent/profile_tools.js`、`actions/settings.js`、`reminders.js`、`lib/reminders.js`、`location.js`、`agent/local_history.js`、`agent/tts.js:speakConfirmation`、`actions/alarms.js` 超时与错误分支、`local_actions.js` 英文路径。

---

## 四、语音识别（STT）专项重设计（P0）

> **核心事实（真机实测）**：v0.3.15 → v0.3.18 连续四个版本陷入“修好一种故障模式、打坏另一种场景”的跷跷板循环——到 v0.3.18 时连长句都开始不稳定/识别失败，反而劣于 v0.3.16（长句稳定）。与此同时，四版期间所有模拟器与 Node harness 测试均 100% 通过。这直接证明：**现行 STT 链路架构本身存在根本缺陷，且“仅凭模拟器/合成音频验证”的工程方法论已失效。**

### 4.1 现链路不稳定的根因分析（以 v0.3.10 → v0.3.18 故障史为证）

#### A. 逐版本回归故障时间线（代码 Diff 铁证）

| 版本（Commit） | 当时改动 | 真机表现 | 根因定位（代码证据） |
|---|---|---|---|
| **v0.3.10**（test43） | 使用 SDK `mic_stream_to_phone`（16 kHz PCM16LE，32 KB/s 不可靠 BLE 包） | 录 6 秒手机仅收到 2.28 秒，Groq 返回残缺/幻觉 | iPhone BLE 栈对高频小包严重限流，上行丢包 >60%（`docs/stt-troubleshooting-handoff.md:36-55`） |
| **v0.3.11–v0.3.13** | 引入 Plan B `mic_adpcm.c`（8 kHz 4-bit IMA-ADPCM，4 KB/s 经可靠 AppMessage 645 B 包） | 基本可用，但偶发开头丢失/不稳 | 640 B 大包单在途停等（Stop-and-Wait）；无抗混叠滤波；硬编码 `+12 dB` 增益 |
| **v0.3.15**（`1d1b8b5`） | 试图修开头丢失：新增 160 ms 预录缓冲 + 预置 `ima_idx = 18`（步长 41）+ 环形队列满时覆写 `ring[ring_head]` | **全线崩溃**：“测试测试”→“感谢观看”，“12345678”→“。” | 满载覆写正在发送中的 `ring[ring_head]` 导致 `outbox_sent_cb` 误弹出未发包并破坏 ADPCM 帧序；预置大步长扭曲弱语音 |
| **v0.3.16**（`a939255`） | 回退预录与步长预置；满载改为丢弃新包以保护在途 `ring_head` | **长句恢复正常**（“明天下午三点提醒我去开会”准确），自然短句“好的”正常；但平直重复句（“测试测试”）与数字串（“12345678”）仍出“谢谢观看”/“。” | `stt.js` 仍无真实 WAV 可观测性；`LANGUAGE_CODE=''` 时未回退 `UI_LANGUAGE` 传 `zh`；手表 `seq = seq_sent` 掩盖丢包；默认长热词与低信噪比短句诱发 Whisper 幻觉 |
| **v0.3.17 / v0.3.18**（`def247e` / `1c9a4ac`） | 同批叠加 3 项未经过真机 WAV 实听的修改：① `trimExcessSilence`（门限 `max(floor+3, maxChunkDb-18)`，仅对 `>=7` 分片生效）；② `normalizePcmChunks`（最高 10× 线性增益）；③ `mic_adpcm` 满载挪指针淘汰 `ring_head+1`（句中丢包） | **严重退化：连长句都不稳定、整体不如 v0.3.16**（但模拟器与 Node 单测全绿！） | 见下方 **5 大结构性根因** |

#### B. 为什么 v0.3.17/v0.3.18 连长句都退化了？—— 5 大代码级根因

1. **根因 1（直接引爆长句退化）：`trimExcessSilence()` 专门误杀长句首尾弱音节（`app/src/pkjs/agent/stt.js:99,228-256`）**
   - v0.3.16 的 `stt.js:89-91` 曾血泪注释：`Silence trim is disabled: on quiet speech the adaptive floor can cut whole words off both ends.`
   - v0.3.17 重新开启 `trimExcessSilence`，且设 `EXCESS_SILENCE_MIN_CHUNKS = 7`——**短句（≤6 分片）被豁免，裁剪专门作用在长句（≥1.12 s）上！**
   - 其门限公式 `gate = Math.max(floor + 3, maxChunkDb - 18.0)`（`stt.js:235-237`）对真实手腕 MEMS 录音是致命的：长句中只要出现一次爆破音/呼吸声/按键碰触（`maxChunkDb = -6 dBFS`），`gate` 就抬升到 `-24 dBFS`，把句首/句尾正常音量（`-26..-36 dBFS`）的词整段切掉！
2. **根因 2（放大底噪/扭曲动态）：手机端粗暴线性峰值 AGC（`app/src/pkjs/agent/stt.js:105-108,258-300`）**
   - `normalizePcmChunks` 仅按全段单一最大峰值 `peakSample` 决定增益：有单点毛刺（`>=22000`）时增益直接归 `1.0` 失效；无毛刺时施加高达 `10x`（+20 dB）线性增益，将 4-bit IMA-ADPCM 量化沙沙声和 MEMS 底噪整体抬至 `-28 dBFS`，直接触发 Whisper / SenseVoice 幻觉或破坏服务端神经网络 VAD。
3. **根因 3（句中黑洞静默拼接）：`mic_adpcm.c` 满载淘汰 `ring_head+1` + 手机端无缝硬拼（`mic_adpcm.c:209-225`, `stt.js:1475-1505`）**
   - Emery 在会话追问时堆内存碎片化，`mic_adpcm` 可能仅分配到 `6` 槽（`0.96 s`），即使满配 `16` 槽也仅 `2.56 s`。长句说话期间一旦 iPhone BLE 出现瞬时抖动（300–800 ms 延迟），队列立刻满载；v0.3.17 淘汰 `ring_head+1` 导致**句子中间凭空消失若干个 160 ms 块**（如 `seq` 跳变 `0, 1, 5, 6`），而手机端 `stt.js` 仅递增 `capMissing` 计数，随后将不连续的 PCM **无缝拼接**成一个时间轴错乱的 WAV 发给模型，把完整长句拼成语无伦次的碎片。
4. **根因 4（手表端声学失真源）**：
   - **无抗混叠滤波的 2:1 粗糙降采样**（`mic_adpcm.c:385-386`）：仅做 `(c0 + c1) >> 1` 两点平均就从 16 kHz 降到 8 kHz，4–8 kHz 齿擦音（s/sh/x/c）与 MEMS 高频底噪直接混叠折返进 0–4 kHz 语音频带。
   - **固定 `+12 dB`（`<< 2`）前置硬放大**（`mic_adpcm.c:26,246-252`）：无法适应抬腕距离变化，近距离说话直接硬削波，远距离仍偏小。
   - **默认强制注入中文长提示词**（`stt.js:113`）：无论用户是否需要，每次请求都附带长 `DEFAULT_PROMPT_ZH`，在低信噪比短音频上极易诱发 Whisper 类模型发生提示词漂移/幻觉。
   - **服务端冷启动与超时错配**：历史实测 SiliconFlow 冷启动可达 32 s，而 `stt.js:45` 硬编码 12 s 看门狗直接掐断（`docs/stt-troubleshooting-handoff.md:23`）。
5. **根因 5（工程盲飞）：四版全盲调、模拟器制造虚假安全感**
   - 手机端从未保存过任何一帧真实组装出的 WAV，开发与排障全程靠猜“音频大概长什么样”；而 `test_stt.js` 与 `pebble emu-mic` 喂入的是无混叠、无削波、无 BLE 抖动的理想音频，导致**模拟器 100% 绿灯、真机连续四版翻车**。

---

### 4.2 端到端 STT 重设计（可靠性第一）

#### A. 分环节备选方案对比与选型决策

##### 1. 采集与传输架构对比（核心瓶颈：iPhone BLE 稳定性）

| 方案 | 码率与单包 | 优点 | 缺点 / 风险 | 结论 |
|---|---:|---|---|---|
| **方案 A（推荐主方案）**：`mic_capture` 16 kHz → **抗混叠低通 FIR** → 8 kHz **独立块 IMA-ADPCM** → **320 B 稳态小包**（80 ms/包）+ **大环形缓冲（目标 4–6 s）** + 严格 ACK 可靠 AppMessage | **4.0 KB/s**<br>（325 B / 80 ms，12.5 包/秒） | ① 4 KB/s 在 iPhone BLE 有 ≥2× 吞吐裕度；② 单包 80 ms（比现版 160 ms 减半），BLE 排队更平滑、端到端尾延迟更低；③ 4–6 s 缓冲可完全吞掉 1–5 s 语音的整段突发，即使 BLE 短暂卡顿也 **0 丢包**；④ 每包独立 `pred/idx/crc8`，单包不污染后包 | 仍有轻微 4-bit ADPCM 量化底噪（通过抗混叠 LPF + 合理增益可把语音 SNR 控制在 >25 dB，远超 ASR 需求） | **v0.4.0 默认主通路** |
| **方案 B（高精度备选 / 可切换实验模式）**：`mic_capture` 16 kHz → 抗混叠 LPF → **8 kHz 8-bit G.711 μ-law PCM** → AppMessage 分包 | **8.0 KB/s**<br>（643 B / 80 ms） | ① 无预测器状态、零斜率过载与量化追踪失真，中文平直声调与数字串音质极纯净；② 编码仅 1 次查表，CPU 几乎零开销 | 码率翻倍至 8 KB/s，逼近 iPhone BLE AppMessage 上限，长句易触发流控背压；同内存下缓冲时长减半 | **作为可配置高清模式（Phase 1 真机 A/B 实测带宽达标后再决定是否默认）** |
| **方案 C（超低码率备选）**：嵌入式 **Speex Narrowband（8–15 kbps）** 或 Opus | **1–2 KB/s** | 码率极低，32 KB RAM 可整段录完 15 秒再批量传（Store-and-Forward），彻底免疫实时抖动 | 移植 C 库增加 ~25–40 KB 固件体积与 Cortex-M 算力风险；声码器伪影可能影响部分 Whisper 模型 | **暂不纳入 v0.4.0**，仅当方案 A 真机仍出现不可消除的 BLE 丢包时启用 |
| **方案 D（系统兜底）**：Pebble 原生 `DictationSession`（系统听写） | 系统私有通道 | iPhone BLE 稳定、零自维护成本 | 依赖 Rebble 服务、无法自定义模型/热词/中文优化 | **保留为“未配置 STT”或“连续传输失败”时的一键兜底** |
| *明确淘汰*：SDK `mic_stream_to_phone`（16 kHz 原始 PCM） | 32.0 KB/s | 无需自己编码 | iPhone 实测丢包 >60%，系统级不可修复 | **彻底移除，不再作为备用通路** |

##### 2. 手机端音频后处理（DSP）与服务商请求对比

| 环节 | 旧版做法（v0.3.17/18） | v0.4.0 新设计（“不破坏原声”原则） |
|---|---|---|
| **手表端前端处理** | 160 ms 盲丢 + 40 Hz DC + 硬编码 `+12 dB`（`<<2`）+ 两点平均无抗混叠降采样 | ① 35 ms PTT 震动完毕后再延时 40 ms 开麦 + 仅丢前 80 ms（4 回调）PDM 稳定期（把开头盲区从 160 ms 砍半）；② 60 Hz 1 阶 DC 阻断 + **7 阶定点低通 FIR（截止 ~3.4 kHz @ 16 kHz，仅加减与移位）** 再 2:1 抽取，彻底消除混叠；③ **温和 `+6 dB`（`<<1`）或软限幅（Soft-Clip）**，严禁硬削波 |
| **丢包与队列满策略** | 满载挪指针删 `ring_head+1`，手机端无缝硬拼接 | ① 手表端**绝不静默删句中包**：扩大缓冲至 4–6 s（按 325 B 独立小槽池分配，24 KB ≈ 75 槽 ≈ 6 秒！），并**在真正满载时明确告知用户“蓝牙拥堵，请重试”或标记截断位**；② 手机端若检测到 `seq` 缺口，**绝不硬拼**——按缺口长度填入精准零值静音并记录 `gap_ms`，若丢包率 >15% 直接终止上报“蓝牙传输丢包，请重试”而非送垃圾音频给 Whisper |
| **手机端静音裁剪与 AGC** | `trimExcessSilence`（`maxChunkDb - 18 dB`）+ 最高 10× 峰值线性 AGC | **默认完全关闭静音裁剪与激进 AGC（直通原声 WAV）！** 仅保留可开关的极温和软归一化（上限 +6 dB，仅当全段 RMS < -38 dBFS 且无削波时生效，且默认 OFF，必须通过真机 A/B 对比证明正向收益才允许打开） |
| **服务商请求参数** | 始终注入长串 `DEFAULT_PROMPT_ZH`；统一 12 s 死超时 | ① 显式传递 `language`（默认按 `ui_lang` 给出 `zh`/`en`）；② **`prompt` 热词默认为空**（仅在用户手动填写热词时发送，杜绝 Whisper 提示词幻觉）；③ 按服务商分层超时（Groq / OpenAI 15 s、SiliconFlow / 自定义 28 s，并支持 1 次幂等重试）；④ 强制 `temperature=0`（Whisper 传 `temperature=0` 字段抑制随机幻觉） |
| **流控与串台防护** | `root_window` / `session_window` 各管一套；无包序号连续性门禁 | 唯一 `voice_engine.c` + 唯一 `stt/pipeline.js`：每轮全局单调 `round_id`，`VOICE_START` / `VOICE_CHUNK` / `VOICE_END` / `VOICE_CANCEL` 全部绑定 `round_id`；`VOICE_END` 携带 `total_chunks` 与 `dropped_chunks`，手机端必须校验收齐（或显式宽限 400 ms 等尾包）后再封装 WAV |

#### B. 新 STT 端到端数据流图

```mermaid
flowchart LR
    Mic["Emery MEMS 16kHz"] --> Pre["80ms 稳定 + DC阻断 + 7阶抗混叠LPF + 软限幅"]
    Pre --> Enc["8kHz 独立块 IMA-ADPCM (或可选 u-law)<br/>每块 80ms = 320B + 6B头(seq/pred/idx/crc8)"]
    Enc --> Pool["24KB 碎片安全槽池 (最多 ~6s 缓冲)<br/>满载显式报错, 绝不静默删句中包"]
    Pool --> BLE["AppMessage 可靠串行发送<br/>(附带 round_id, 有界重试)"]
    BLE --> Rx["PKJS stt/assembler.js<br/>按 round_id/seq 校验, 缺口填静音不硬拼"]
    Rx --> Wav["stt/wav.js 封装标准 PCM16 WAV<br/>(默认零裁剪、零激进AGC)"]
    Wav --> Forensic["[可选] 取证环缓存<br/>Clay内建试听下载 / LAN上报"]
    Wav --> Cloud["stt/client.js (temperature=0, 默认无prompt)<br/>Groq / OpenAI / SiliconFlow / Gemini / Custom"]
```

---

### 4.3 内建取证能力设计（手机端实际 WAV 可听、可下、可分析）

> **设计原则**：永远不再靠猜“手机发出去的 WAV 到底有没有声音/有没有截断/有没有噪音”。v0.4.0 将 WAV 取证作为一等公民内建在 `stt/forensic.js` 与 Clay 设置页中，**默认关闭（零开销、零隐私留存），一键开启即用**。

#### 1. 手机端取证环（`pkjs/stt/forensic.js`）
- 开启 Clay 开关「**录音取证模式**」后，每次 `stt/wav.js` 生成最终待上传的 `Uint8Array` WAV 时，将其与完整元数据写入**内存环形缓冲（保留最近 3 轮，上限 ~300 KB，绝不写入容量受限的 `localStorage`）**。
- 每条取证记录包含：
  - `wavBase64`：与实际 `POST` 给 STT 服务商的字节流 **bit-for-bit 完全一致**（8 kHz 16-bit mono WAV = 16 KB/s，5 秒 WAV 仅 80 KB → base64 约 107 KB）。
  - `meta` 结构化 JSON：
    ```json
    {
      "round": 12, "ts": "2026-12-04T22:30:11Z",
      "codec": "ima-adpcm-8k", "sampleRate": 8000,
      "wallMs": 3120, "wavMs": 2880, "ratio": 0.92,
      "rxChunks": 36, "expectedChunks": 36, "watchDropped": 0, "missingSeqs": [],
      "rmsDb": -21.4, "peak": 14820, "clippedSamples": 0, "snrDb": 18.2,
      "provider": "groq", "model": "whisper-large-v3-turbo",
      "lang": "zh", "promptLen": 0, "httpStatus": 200, "httpMs": 1140,
      "transcript": "明天下午三点提醒我去开会"
    }
    ```

#### 2. 两条零摩擦导出通路（真机 iPhone / Android 均实操可用）
- **通路 1（零外部依赖，首选）：Clay 设置页内建试听与一键保存**
  - 打开 Clay 设置页时，`index.js` 将最近 1–3 条取证摘要与最近 1 条 `wavBase64` 通过 `clay.meta.userData` 传入 WebView（或按体积仅传最近 1 条 ≤160 KB 的 WAV，避免 URL hash 超长）。
  - Clay 页面「诊断与取证」区直接渲染：
    - 结构化指标卡（时长、丢包、削波、SNR、耗时、识别文本）；
    - 原生 HTML5 播放器 `<audio controls src="data:audio/wav;base64,...">`，**手机上 3 秒直接回放刚才那条录音**；
    - 一键下载/分享按钮 `<a download="mica-r12.wav">保存 WAV 文件</a>`（iOS Safari / Pebble WebView 支持直接保存到「文件」或 AirDrop 给开发机）。
- **通路 2（开发调试高速通道，可选）：局域网取证接收端（`forensic_upload_url`）**
  - 高级设置提供一个可选字段「取证上报地址」（如 `http://192.168.1.50:8787/mica-wav`），留空即完全禁用。
  - 填写后，每轮录音完成异步 `POST` 原始 WAV 二进制（`Content-Type: audio/wav`，`X-Mica-Meta: <base64 JSON>`），开发机运行一个 30 行 Python 脚本自动落盘 `r012_223011.wav` + `r012_223011.json`，支持批量频谱分析与离线回放给不同 ASR 模型做 A/B 对比。

---

### 4.4 真机验证门禁（Hard Gate — 严禁只凭模拟器证据交付）

> **硬规则**：凡涉及手表采集（`mic_capture`）、音频编解码、BLE 音频传输、手机端组装/DSP 或 STT 请求参数的改动，**严禁仅凭模拟器（`pebble emu-mic`）或 Node harness 测试结果判定通过、合并或发布**。模拟器仅作为“编译与协议逻辑前置检查”，真机实测为唯一放行门禁。

#### 门禁 1：前置自动化检查（必要非充分条件）
- C 宿主编解码闭环测试：16 kHz 标准人声与多音信号经 `LPF → 降采样 → ADPCM 编解码` 后，计算重建 SNR ≥ 25 dB、无混叠尖峰、丢包校验 100% 检出。
- PKJS `stt/*` 单测 100% 通过（组装、缺口填静音、WAV 头校验、超时/重试、轮次隔离、取证打包）。

#### 门禁 2：真机标准 4 组 12 条语料测试（Pebble Time 2 `emery` + 真实手机配对）
必须在开启取证模式下，由真人在正常抬腕说话距离录完以下 4 组：

| 组别 | 目的 | 标准测试向量（每组 3 条） | 最低通过标准 |
|---|---|---|---|
| **A 组：自然短句** | 防首尾截断、防最短时长误杀 | `好的` / `停` / `开灯` | 3/3 准确 |
| **B 组：平直重复句** | 专测 v0.3.16 失败型（防“谢谢观看”幻觉） | `测试测试` / `喂喂喂` / `打开打开` | ≥ 2/3 准确，**0 次幻觉** |
| **C 组：单调数字串** | 专测句内停顿（防“。”空结果） | `12345678` / `验证码 384920` / `明天十点半` | ≥ 2/3 准确，**0 次空/句号** |
| **D 组：完整长句与复合句** | 严防 v0.3.17/18 跷跷板回归 | `明天下午三点提醒我去开会` / `取消明早十点闹钟，设置今天晚上十点闹钟` / `帮我查一下今天天气需要带伞吗` | **必须 3/3 = 100% 准确** |

- **总通过率要求**：**≥ 11/12（91.7%+）**，且 **B/C/D 组不得出现任何一次 Whisper 经典幻觉（“感谢观看/谢谢观看/中文字幕/纯句号”）**。

#### 门禁 3：真机取证 WAV 物理体检（必须导出并检查实际 WAV）
对门禁 2 导出的真机 WAV 执行客观检查 + 人耳听检：
- `watchDropped == 0` 且 `missingSeqs.length == 0`（BLE 零静默丢包）；
- `0.80 <= wavMs / wallMs <= 1.05`（无采样率错配或大段缺失）；
- `clippedSamples / totalSamples < 0.5%`（无削波失真）；
- 人耳回放确认：首字不缺、尾字不截、无高频刺耳混叠声、无震动马达嗡鸣、静默段干净。

#### 门禁 4：真机稳定性与不退化 A/B 验收
- 连续 10 轮混合长短句 + 中途 `BACK` 取消 2 次 + 会话页追问 3 轮：零重启、零卡死、零轮次串台、背光与勿扰均正常恢复。
- **不退化基线**：把门禁 2 录下的真机取证 WAV 归档为 `real-hardware-corpus`（离线留存），后续任何 STT 改动必须先拿这套**真实手表录下的 WAV**跑离线回归，证明对全部 12 条真机样本的识别结果严格等于或优于上一基线，再上真机复验。

---

## 五、v0.4.0 重写蓝图

### 5.1 架构设计原则（Clean-Slate Mica）

1. **零 Billy / Bobby 残留**：全仓 0 处 `billy`/`bobby` 标识符，统一 `mica_*`（C 前缀）、`MICA_LOG_*`（分级日志宏）、`mica.*`（存储键命名空间）；保留商店 UUID（`200ccc4b-d077-429b-919d-bc7faff368a8`）并在首次启动时一次性清理旧键残留。
2. **单一事实源（Single Source of Truth）**：
   - C 端全局内存态 `MicaSettings` 缓存所有设置（零热路径闪存读）；
   - 唯一的 `VoiceEngine`（封装抗混叠 `mic_adpcm` + 可选 μ-law 编码 + VU 包络 + 背光呼吸 + 轮次状态机 + 系统听写终极兜底），同时服务待机主页与会话追问，彻底消除双份拷贝与不可靠的 `mic_stream_to_phone`；
   - 唯一的 `Protocol` 编解码层（严格校验每个 `Tuple` 的 `type` 与 `length`，统一带 `req_id` 关联请求与响应）；
   - PKJS 唯一的 `presets.js`（LLM + STT 预设统一定义，打包注入 Clay 页面，告别双份硬编码）、唯一的 `http.js`（统一 XHR 超时/看门狗/重试/错误分类）、唯一的 `transport.js`（严格 FIFO 单在途或序号保序 AppMessage 队列，禁止任何模块绕过队列直发 `Pebble.sendAppMessage`）。
3. **无黑魔法、无隐式全局单例**：删除 `action_menu_crimes.c`、`bmalloc` ARM `lr` hack、`b*_create` 猜测内存 hack；窗口间状态显式通过 `window_get_user_data` 传递，每个模块成对实现 `init`/`deinit`。
4. **净代码规模目标**：在保持 100% 有效功能对等的前提下，C 端预计从 17,143 LOC 精简至 **~8,500–9,500 LOC**（降幅 ~45%），PKJS 端预计从 10,624 LOC 精简至 **~6,000–6,800 LOC**（降幅 ~40%）。

---

### 5.2 UI 设计方案：待机主页保留 + 其余界面全新设计

#### A. 明确保留项：对讲机 LCD 频道待机主页（`ui/home_window.c`）

> 严格按 jian 决定：**布局、视觉风格、比例与交互原样保留**（仅将底层语音引擎、闹钟数据源修复与背光缓存接入新架构）。

构成要素精确规格（`emery` 200×228 固定坐标系，确保录制时 Pebble OS 底部 36 px 麦克风隐私条出现时**零跳动、零裁剪**）：

1. **底色与反射感**：
   - 待机/转写底色 `GColorLightGray`（黑白屏回退 `GColorWhite`），高声压录音（`env >= 68`）迟滞切 `GColorWhite`（回落阈值 `<= 28`），无旧版红色 `cobble_warning`。
2. **区 1 — 顶部时间栏（`y = 0..21`）**：
   - 居中 `FONT_KEY_GOTHIC_18_BOLD` 黑字显示 `HH:MM`（分钟级刷新），`y = 21` 1 px 黑色全宽分隔线。
3. **区 2 — 仪器状态条（`x = 8..192, y = 27..55`，2 px 黑圆角框 `r = 5`）**：
   - 左侧黑底反白徽章（`w = 50, h = 20, r = 4`）：待机闪烁 `TX/RX` ↔ `RX ·`（600 ms 节拍）；探针 `PREP`；录音 `TX ON`；转写 `RX`。
   - 中部状态徽章（`w = 52, h = 20, r = 4`，2 px 描边；断连时黑底白字反转）：待机 `SQL` / `NO BT`；探针 `INIT`；录音 `REC %ds`；转写 `STT`。
   - 右侧 5 格阶梯 RF 信号条（宽 5 px、间距 3 px、高度 `5/8/11/14/17 px`）：待机按电量分级并带轻微 1 格呼吸，录音满 5 格，转写 3–4 格交替。
4. **区 3 — 中央频道读数区（`y = 55..140` 垂直居中）**：
   - 主编号 `CH-01` .. `CH-05`（`FONT_KEY_BITHAM_30_BLACK`），空闲时左右两侧（`x = 13` / `x = w - 14`）绘黑色三角形切换箭头。
   - 频道名称（中文 `MICA_ZH_18` / 英文 `GOTHIC_24_BOLD`）：`CH-01 闹钟管理` / `CH-02 计时器` / `CH-03 日程提醒` / `CH-04 今日简报` / `CH-05 更多菜单`。
   - 副行提示（优先度：准备中 > 2.5 s 瞬态通知 > `CH-01` 下一闹钟 `ALM · <时间>` — **v0.4.0 修复为读取 Mica 本地闹钟与系统闹钟的较早者**）。
5. **区 4 — 14 段等高水平 S-Meter 仪表盒（`x = 8..192, y = 140..182`，2 px 黑圆角框 `r = 5`）**：
   - 14 个等高块（`9×13 px`，间距 3 px，水平居中），下方 1 px 黑底线 + `-20` / `0` / `+3` 刻度（`GOTHIC_14_BOLD`）。
   - 三态动效：待机最左 0..2 格环境底噪脉动（600 ms）；录音 85 ms Q8 平滑包络 + 3 tick 峰值保持块；转写 180 ms 2 格往返扫描。
6. **区 5 — 底部实心黑控制条（`x = 8..192, y = 190..222, r = 5`）**：
   - 待机：`短按打开 · 长按说话`；探针：`准备录音 · 返回取消`；录音：`短按发送 · 返回取消`；转写：`正在识别 · 返回取消`。
   - **OS 隐私条融合**：当 `layer_get_mic_accessory_bounds()` 可用且处于录音态时，自动在系统左下麦克风图标右侧渲染等高紧凑圆角药丸 `短按发送·取消`，保持视觉浑然一体。
7. **交互与反馈**：`UP`/`DOWN` 或触屏左右 46 px 边缘切频道（15 ms 棘轮震动）；`SELECT` 短按进入频道 / 结束录音；`SELECT` 长按 350 ms 触发原地 PTT（35 ms 震动）；`BACK` 取消录音/转写或退出应用；待机空闲定时返回表盘。

#### B. 其余界面全新原创设计方案（全系「手持仪表 / 无线电终端」统一设计语言）

告别 Billy/Bobby 的彩色圆角泡泡 + 多套杂乱状态栏，v0.4.0 全部子页面统一采用与待机页一脉相承的**高对比度单色仪器风（灰/白液晶底 + 黑色粗框线 + 主题色点缀条）**，零冗余图层，字体与间距统一由 `ui/theme.c` 管理：

| 界面 | 旧版痛点 | v0.4.0 全新设计方案 |
|---|---|---|
| **会话窗 `ui/chat_window.c`** | 2,873 LOC 巨无霸；顶栏+系统栏双栏占高；全屏录音覆盖整个视图层且重复一套 S-Meter | **「收发报文带 + 底部抽屉式收音条」**：<br>1. 精简单行 22 px 顶部通联栏（左侧状态徽章 `TX`/`RX`/`OK`，右侧时钟，去掉无意义的静态 `438.500 MHz` 占位与系统 `StatusBarLayer` 叠层，释放 16 px 净阅读高度）。<br>2. 报文区改为统一扁平卡片流：用户提问用黑底白字左对齐紧凑条（`> 提问`），Mica 回复用白底全宽无缩进高密度排版（节省边缘像素多显 20% 汉字），工具动作使用轻量单行内联徽章（如 `[✓ 闹钟 07:00]`）替代臃肿 `info_layer`。<br>3. **复用共享组件 `ui/radio_hud.c`**：追问录音时仅在底部弹出 76 px 紧凑仪表抽屉（内含精简 14 段 S-Meter + `REC %ds` + 融合隐私条），上方仍保留最近一条对话上下文，不再白屏切换且代码 100% 复用。<br>4. 保留触控拖拽惯性；去掉 `ActionMenu` 黑魔法（改为轻量底部 2 项快选条：短按说话、长按重发/澄清）。 |
| **会话富卡片 `ui/cards/`** | 天气卡片拆 3 文件、`wind_speed` 算了不画、数字/倒计时风格割裂 | 统一 `MicaCard` 规格（2 px 黑框、圆角 4 px、8 px 内边距）：<br>- **统一天气卡**：合并当前+单日+多日为单一自适应卡（主温大字 + PDC 图标 + 高低/体感/风速 + 可选 3 日紧凑行）。<br>- **统一计时器卡**：仪器大数字倒计时 + 进度条。<br>- **澄清选择卡**：反白高亮行直接嵌入报文末尾，上下键移动选中框、短按确认，原生无黑魔法。（地图卡已砍掉） |
| **频道内页：闹钟 / 计时器 / 提醒（`ui/list_window.c`）** | 3 个文件各复制一套 36 px 顶栏；空状态依赖 684 LOC `FaceLayer` 吉祥物；删除要走复杂 `ActionMenu`；提醒完全依赖在线拉取 | **统一泛型仪器列表窗（纯 `emery` 200×228 布局，零 `PBL_ROUND`/`PBL_BW` 分支）**：<br>- 顶栏与待机页一致（频道编号 `CH-01 闹钟` / `CH-02 计时` / `CH-03 提醒` + 右侧计数 + 时钟）。<br>- 列表行高对比度排版：左大号时间/倒计时，右标签+重复周期徽章（`每日`/`工作日`/`一三五`）。<br>- 交互极简：上下选择，`SELECT` 短按查看详情/暂停计时器，**长按 `SELECT` 直接弹出 2 步确认删除条**（免去重型 `ActionMenu`）；空状态采用简洁 LCD 线框图标 +「长按主页键语音新建」引导，彻底卸掉 684 LOC `FaceLayer`。<br>- **提醒页离线直开**：直接读本地事实源展示与删除（秒开、零等待转圈），删除/新建同时异步镜像同步 Rebble Timeline（失败静默）。 |
| **更多菜单 `ui/menu_window.c`** | 8 项塞入无用配额/法律；全局静态数组 | 精简紧凑单列菜单（默认 4–5 项）：`今日简报`、`连接自检`（页内实时显示 LLM + STT 双项延迟与状态，不再发系统通知了事）、`设备状态`（显示当前 Provider/STT 模式/蓝牙/电量/版本）、`关于 Mica`（纯文本简洁说明）。彻底删除 `quota_window`、`consent`、`release_notes`。 |
| **响铃页 `ui/ring_window.c`** | 仍使用 Bobby 侧边栏样式 | 全屏反白高闪烁仪器告警屏：顶部 `ALARM` / `TIME UP` / `REMINDER` 粗横幅、中央特大号时间/已超时计时 + 标题、底部双键指示（`UP 贪睡 10m/1m` · `DOWN/SELECT 停止`），配合主题色 RGB 背光频闪。 |
| **Clay 手机设置页（`pkjs/config/`）** | 40 项混塞 2 个大区块；`custom_config.js` 硬编码中英 DOM 替换和双份预设 | **4 张清晰卡片 + 纯数据驱动渲染**（已移除 TTS、Runtime、配额等废弃项）：<br>1. **AI 大脑**：服务商、预设、Key、（仅 custom/本机显露地址与模型）。<br>2. **语音识别（STT）**：服务商预设、Key、转写语言、热词（折叠）；页顶实时状态徽章提示「已启用手表直录 / 将使用系统听写」。<br>3. **手表体验**：语言、背光模式、7 色背光、待机超时、快捷启动、听写勿扰、闹钟/计时器震动。<br>4. **工具与取证**（默认折叠）：助手记忆、位置开关、单位、诊断日志开关、**录音取证开关 + WAV 试听/下载 + 可选局域网上报地址**、日志盒+清空。 |

---

### 5.3 新架构设计（C 端 & PKJS 端）

#### A. C 端模块架构（`app/src/c/`，纯 `emery`）

```mermaid
flowchart TD
    Main["app.c (入口与生命周期)"] --> Bus["core/bus.c (唯一 AppMessage 路由 & 严格 Tuple 校验)"]
    Main --> Settings["core/settings.c (RAM 缓存 + persist + 背光/焦点管理)"]
    Main --> SchedSvc["service/schedule_service.c (静态槽池: 闹钟/计时器/本地提醒 + Wakeup)"]
    Main --> HealthSvc["service/health_service.c (HealthService 快照)"]
    Main --> Voice["service/voice_engine.c (唯一录音状态机: 抗混叠编码 + VU + 背光呼吸 + 系统听写兜底)"]
    Main --> ChatSvc["service/chat_service.c (实例级对话模型 + 分片重组)"]

    Voice --> Adpcm["audio/mic_adpcm.c (7阶LPF + 8kHz 独立块 ADPCM/可选u-law + 24KB槽池)"]
    Voice --> Bus
    ChatSvc --> Bus
    SchedSvc --> Bus
    HealthSvc --> Bus

    Main --> HomeUI["ui/home_window.c (保留原样对讲机 LCD 待机页)"]
    HomeUI --> RadioHUD["ui/radio_hud.c (共享 S-Meter / 状态条 / 隐私条融合绘制)"]
    HomeUI --> Voice
    HomeUI --> ChatUI["ui/chat_window.c (全新报文会话窗)"]
    ChatUI --> RadioHUD
    ChatUI --> Voice
    ChatUI --> ChatSvc
    ChatUI --> Cards["ui/cards/* (天气/计时/澄清)"]
    HomeUI --> ListUI["ui/list_window.c (统一闹钟/计时/本地提醒列表)"]
    HomeUI --> MenuUI["ui/menu_window.c (精简更多菜单 & 自检)"]
    SchedSvc --> RingUI["ui/ring_window.c (全新响铃与提醒到点窗)"]
```

**C 端关键边界规则**：
- **纯 `emery` 零平台条件分支**：固定 200×228 彩屏坐标系与 RGB 背光 API，全仓零 `#ifdef PBL_ROUND` / `PBL_BW` 宏。
- **统一排程服务（`service/schedule_service.c`）**：合并管理闹钟、计时器与**本地提醒**（静态定长结构体持久化 + `wakeup_schedule` 共享配额调度），三者均离线可靠响铃/提醒，主页 `CH-01` 与 `CH-03` 直接读本地事实源。
- **唯一 AppMessage 总线（`core/bus.c`）**：全应用只注册 1 个 inbox 和 1 个 outbox 回调；通过固定长度路由表按消息域（`sys`/`settings`/`voice`/`chat`/`sched`/`health`）分发；在解包层统一提供 `bus_read_u32`/`bus_read_i32`/`bus_read_bool`/`bus_read_str` 并强制检查 `tuple->type` 与 `tuple->length`；禁止在回调内同步退订（采用延迟清理标志位）。
- **静态优先内存策略**：排程固定定长静态数组；语音引擎单实例缓冲在启动录音时分配、结束后立即释放（零空闲 BSS）；`ChatSession` 支持按窗口独立实例化（无全局单例冲突），淘汰 `bmalloc` / `sdk.c` / `action_menu_crimes.c` / `speaker_audio.c`。
- **统一日志宏（`core/log.h`）**：`MICA_LOG_E/W/I/D(tag, fmt, ...)`，编译期宏 `MICA_LOG_LEVEL` 统一控制，禁止在业务代码中裸调 `APP_LOG`。

#### B. PKJS 端模块架构（`app/src/pkjs/`）

```mermaid
flowchart TD
    Entry["index.js (启动 / Clay 桥接 / 总路由)"] --> Store["core/store.js (安全 localStorage 封装, 统一 mica.* 命名空间)"]
    Entry --> Config["core/config.js + presets.js (唯一配置与 LLM/STT 预设源)"]
    Entry --> Transport["core/transport.js (严格 FIFO 保序队列 + reqId RPC 超时管理)"]
    Entry --> Diag["core/diagnostics.js (统一结构化日志环)"]

    Entry --> Quiet["services/quiet.js (勿扰状态机与崩溃恢复)"]
    Entry --> Location["services/location.js (GPS 缓存与精度门禁)"]
    Entry --> SttPipe["stt/pipeline.js (单状态机: assemble + wav + forensic + transcribe)"]
    Entry --> Router["router/intent_router.js (本地中/英复合意图优先 -> LLM Agent 兜底)"]

    SttPipe --> SttAsm["stt/assembler.js + wav.js (解码 + 缺口填静音 + 默认原声 WAV)"]
    SttPipe --> SttFor["stt/forensic.js (内存取证环 + Clay试听下载 / LAN上报)"]
    SttPipe --> SttClient["stt/client.js (temperature=0, 分层超时重试, 默认无prompt)"]
    SttClient --> Http["core/http.js (统一 XHR + JS 看门狗 + 重试)"]

    Router --> LocalParser["intents/parser.js (中文完整 + 高频英文短句 & 复合拆分)"]
    Router --> LocalExec["intents/executor.js (独立执行 + 汇总回复)"]
    LocalExec --> WatchRpc["services/watch_rpc.js (闹钟/计时/本地提醒/健康 RPC)"]
    LocalExec --> TimelineMirror["services/timeline_mirror.js (Rebble Timeline 静默镜像, 失败不阻断)"]
    LocalExec --> WeatherSvc["services/weather.js (统一 Open-Meteo + WMO 码表 + 缓存)"]

    Router --> Agent["agent/runner.js (3 轮工具循环 + 历史 + 80 字安全分片)"]
    Agent --> Providers["agent/providers/{gemini,openai,anthropic}.js"]
    Providers --> Http
    Agent --> Tools["agent/tools/{watch,weather,memory,clarify}.js"]
    Tools --> WatchRpc
    Tools --> TimelineMirror
    Tools --> WeatherSvc
    WatchRpc --> Transport
    SttPipe --> Transport
```

**PKJS 端关键边界规则**：
- **零裸 `Pebble.sendAppMessage`**：所有出站消息（控制信令、RPC、聊天分片）全部经过 `core/transport.js` 严格 FIFO 串行保序发送，已移除 `TTS`/`AUDIO_OUT_*`、`IMAGE_*`/`MAP_*` 与 `STT_LEVEL` 回传通道，杜绝任何模块绕过队列直发引发蓝牙碰撞。
- **提醒双写边界（`services/timeline_mirror.js`）**：新建/删除提醒时，先通过 `watch_rpc` 写入手表本地事实源（并同步本地镜像缓存），成功即返回用户成功回执；随后**异步 fire-and-forget** 推送/删除 Rebble Timeline Pin，任何网络或 Token 失败仅写 `diagnostics`，绝不阻断、绝不向用户报错。
- **带 `reqId` 的 RPC 抽象（`services/watch_rpc.js`）**：替代旧版 `actions/index.js` 假 WebSocket 壳。每次请求分配递增 `reqId`，超时期满自动清理映射表，晚到回包自动丢弃不串台。
- **单一工具与 HTTP 基础设施**：`core/http.js` 取代 11 处重复 XHR 样板；`services/weather.js` 统一本地意图天气与 AI 天气卡片的 Open-Meteo 请求、单位规则与 WMO 码表；`core/i18n.js` 取代 7 份 `isChinese()` 拷贝。
- **彻底剥离 `stt.js` 巨无霸**：拆为 `stt/adpcm_decoder.js`、`stt/assembler.js`（缺口填静音不硬拼）、`stt/wav.js`（默认零破坏性裁剪/AGC）、`stt/forensic.js`（取证环 + Clay/LAN 导出）、`stt/client.js`（分层超时 + `temperature=0` + 默认无热词）、`stt/pipeline.js`（唯一状态机，彻底移除已淘汰的 `mic_stream_to_phone` 冗余分支）。

---

### 5.4 新旧契约主要差异对照（零兼容包袱）

> 依据 jian 决定：**不考虑商店存量用户，不做兼容层与迁移脚本**，以下仅简要记录 v0.4.0 新契约与 v0.3.18 旧契约的主要差异，便于评审与调试。

| 契约维度 | v0.3.18 旧契约 | v0.4.0 新设计 | 主要精简与收益 |
|---|---|---|---|
| **App UUID** | `200ccc4b-d077-429b-919d-bc7faff368a8` | **保留原 UUID**（顶上现有商店列表 `aaa6d001f0804661b582b085`） | 保持原商店条目连续性；手表与手机首次启动检测 schema 版本并一键清理旧键残留 |
| **`package.json` 元数据** | 含 `companionApp.android`（`com.tombo.billyassistant.companion`） | 删除整个 `companionApp` 字段 | 彻底脱离 Billy Android 伴侣 App |
| **`messageKeys`** | **150 个**平铺混杂键（含 30 个仅 JS 配置键、Billy 配额/伴侣/旧 Widget/TTS/图传键） | 精简至 **42 个**规范前缀键（`REQ_ID`、`SYS_*`、`CFG_*`、`VOICE_*`、`CHAT_*`、`CARD_*`、`SCHED_*`、`HEALTH_*`） | 键数量减少 72%，彻底移除 TTS/地图/图传/伴侣/配额键；手表启动一次拉齐全部手表设置包 |
| **手表 `persist` 键** | 23 个分散编号（`1..23`，含 14 个单键逐个读） | **迁至独立区间 `100..102`**：`100` Schema 标记、`101` `SETTINGS` 结构体块、`102` `SCHEDULES` 定长块；首次启动自动删除旧键 `1..23` 并重置旧 `wakeup` | 永不与旧键碰撞，闪存读减少 95%+，杜绝半截写入与旧脏数据污染 |
| **Clay 配置键** | 40 项平铺（含 `ASSISTANT_RUNTIME`、`GEMINI_MONTHLY_BUDGET_USD`、4 个 TTS 项、大小写混杂 `languageCode` / `UI_LANGUAGE`） | 精简至 **~24 项**统一小写下划线命名（`ui_lang`、`llm_provider`、`llm_preset`、`stt_provider`、`backlight_mode`、`backlight_color`、`forensic_enabled` 等），彻底删去运行时/配额/TTS/隐藏残留键 | 命名统一、预设单一源、不再靠 `custom_config.js` 硬补 300 行 DOM 补丁 |
| **`localStorage` 键** | 14 个键、4 种命名风（含 `billy_*`、`oldLon`、`androidCompanionSeenAt`） | 统一 `mica.` 前缀（`mica.config`、`mica.history`、`mica.reminders`、`mica.weather`、`mica.location`、`mica.quiet`、`mica.diag`） | 全量经 `core/store.js` 异常安全封装，清晰可控 |
| **AI 内部协议** | `BILLY_CLARIFICATION_ANSWER` 字符串头、`*_billy_user_*` 工具名、`<<!!WIDGET:...!!>>` 遗留帧 | 纯 JSON/结构化消息：`CARD_CLARIFY_REPLY`、`get/save/delete_user_memory` 工具名、原生 `CARD_*` 消息 | 零字符串拼接协议解析，彻底清除 `billy` |

---

### 5.5 分阶段实施计划与质量门禁

> 推荐采用**新目录/新分支并行搭建、逐阶段可编译可上机验证**策略，每阶段均产出可运行的 `.pbw` 与自动化单测。

| 阶段 | 目标与范围 | 核心交付物 | 阶段退出标准（Exit Gate） |
|---|---|---|---|
| **Phase 0：脚手架与契约冻结** | 按 §1.8 全部 6 项已拍板决策（保留商店 UUID + 首次启动清旧键、纯 `emery`、砍地图卡与 TTS、删 Billy 遗留弹窗/伴侣、提醒双写、中英意图）初始化 `package.json`、42 个精简 `messageKeys`、C/JS 目录骨架、日志宏与构建/测试脚本 | `package.json`、`core/bus`、`core/log`、`core/settings`、`core/transport`、`core/store`、`core/http`、`core/presets` | `pebble build` 零警告通过；Node 与宿主 C 单测覆盖 `bus`/`settings`/`transport`/`store`/`http`/`presets` |
| **Phase 1（P0）：待机主页 + 全新 STT 链 + 取证系统** | 原样重建对讲机 LCD 待机主页（`ui/home_window.c` + `ui/radio_hud.c`）；重写唯一 `service/voice_engine.c` + 抗混叠 LPF 独立块 `audio/mic_adpcm.c`（24 KB 槽池，移除 `mic_stream_to_phone`）；重写 PKJS `stt/*`（零破坏性组装 + `forensic.js` WAV 取证导出）与 `services/quiet.js` | 可录音、可 S-Meter 呼吸、可导出真实 WAV、可转写回显的最小闭环 `.pbw` | **必须全项通过 §4.4 真机验证门禁 1–4**（12 条 4 组语料 ≥11/12 且长句 3/3、取证 WAV 人耳听检与物理指标全部合格；严禁只凭模拟器放行） |
| **Phase 2：本地服务与频道内页** | 重写 `schedule_service`（统一闹钟/计时器/本地提醒 + 修复 DST & 离线 >7 天 bug + `CH-01` 显示 Mica 闹钟）、`health_service`、`ui/list_window`、`ui/ring_window`、`ui/menu_window`、PKJS `watch_rpc` + `timeline_mirror`（失败静默）+ `intents/*`（中文完整 + 高频英文短句 + 复合指令与取消兜底）+ `services/weather` | 完整 5 频道离线/零 LLM 闭环 | 闹钟/计时器/番茄钟/本地提醒（含断网可用与 Timeline 静默镜像）/找手机/音乐/本地天气/复合指令全通；所有旧 `test_local_intents` 向量 + 英文短句用例全绿 |
| **Phase 3：AI 对话引擎与全新会话窗** | 重写 PKJS `agent/runner` + 3 大 Provider（Gemini / OpenAI 兼容 9 预设 / Claude）+ 全部工具 + 历史 + 记忆；重写 C 端 `chat_service`、`ui/chat_window`（底部抽屉式追问录音）与 `ui/cards/*` | 完整多轮对话 + 每日简报 + 工具调用 + 卡片展示 | 多 Provider 实测 + 单测全绿；连续追问 5 轮无内存泄漏（`heap_bytes_free` 稳定）；长回复拖拽惯性流畅 |
| **Phase 4：Clay 设置页、取证面板与诊断** | 重写 4 卡片 Clay 配置页 + 自动中英同步 + 内建 WAV 试听/下载取证面板 + 诊断日志 | 完整可配置、可取证、可自检的 v0.4.0 RC | `webviewclosed` 保存不破坏任何 Key；手表开关机后全部设置 100% 同步一致；Clay 手机端可实听并下载真机 WAV；模拟器全流程 Smoke 通过 |
| **Phase 5：Parity 核对、压测与真机验收** | 逐项核对 v0.3.18 功能对等表；C 端连续 30 轮录音+对话压测检查 heap 泄漏；全仓 `grep -i "billy\|bobby"` 与 `PBL_ROUND`/`PBL_BW` 归零验证；复跑 §4.4 真机全套 STT 门禁 | `v0.4.0` 正式包 + 验收报告 | `billy`/`bobby` = 0 处、`PBL_ROUND`/`PBL_BW` = 0 处；所有真机与自动化门禁 100% 通过 |

### 5.6 v0.3.18 功能对等清单（Parity Checklist）与测试策略

#### A. 核心功能对等清单
- [ ] 待机主页 LCD 视觉与像素坐标 100% 对等（含 5 频道、14 段 S-Meter、OS 隐私条融合、触屏左右切频道、15 ms/35 ms 震动、空闲退出）
- [ ] `CH-01` 闹钟副行正确展示下一闹钟（修复为优先涵盖 Mica 闹钟）
- [ ] 350 ms 长按原地 PTT + 重设计抗混叠 `mic_adpcm`（可选 G.711 μ-law 实验切换）+ 系统听写终极回退
- [ ] 手机端零破坏性 WAV 封装（缺口填静音不硬拼、默认关闭静音裁剪/激进 AGC/默认热词）+ 分层超时重试 + 轮次防串台 + 内建 WAV 取证试听/下载
- [ ] 3 大 LLM（Gemini / OpenAI 兼容 9 预设 / Claude）+ 4 大 STT 预设 + 自定义端点
- [ ] 完整本地意图（中文完整 + 高频英文短句：闹钟单次/重复、计时器、番茄钟、延时提醒转闹钟、本地提醒双写、取消含模糊兜底、查询、找手机、音乐、本地天气、健康教练/今日简报、复合指令拆分互不阻断）
- [ ] 响铃与提醒到点唤醒（本地为事实源，Rebble Timeline 异步静默镜像）、5 种 `.vibe` 震动曲线、贪睡、重复闹钟重排（修复 DST/跨周）
- [ ] 背光 3 模式 + 7 色 RGB + 录音呼吸 + 失焦释放 + 听写自动勿扰（含崩溃恢复）
- [ ] 中英文双语界面、诊断日志、AI/STT 连接自检；纯 `emery` 零 `PBL_ROUND`/`PBL_BW` 残留；已移除地图卡 / TTS / `consent` / `release_notes` / `quota_window` / `ANDROID_COMPANION`

#### B. 测试策略（4 层防护）

1. **PKJS 单元测试（Node，目标覆盖 100% 核心模块）**：
   - **保留并迁入新模块**：`test_stt.js`（重聚焦 WAV 封装、抗混叠/ADPCM 解码、缺口填静音、分层超时重试、轮次隔离、取证导出）、`test_local_intents.js`（单意图 + 复合指令 + 取消兜底）、`test_stt_presets.js`、`test_openai_provider.js`、`test_anthropic_provider.js`、`test_nominatim.js`（若保留地图）、`test_diagnostics.js`。
   - **彻底重写/新增补齐旧盲区**：
     - `test_transport.js`（FIFO 保序、大包流控、失败重试不乱序、RPC `reqId` 超时防串台）
     - `test_quiet.js`（勿扰状态机、`stopAfterStart` 竞态、90 s 兜底、重启恢复）
     - `test_agent_runner.js`（3 轮工具循环、`stop_for_user`、80 字 UTF-16 代理对安全分片）
     - `test_config_sync.js`（Clay 保存、隐私密钥绝不下发手表、启动全量同步）
     - `test_weather_service.js` & `test_memory_tools.js` & `test_history.js`
   - **淘汰**：旧 `test_regressions.js` 中针对已死 `widgets/index.js` 的用例、`gemini.js` `v1beta/interactions` 遗留用例、以及已被证明误杀长句的旧 `trimExcessSilence`/`normalizePcmChunks` 强耦合用例。
2. **C 端宿主逻辑单测（新增，GCC/Clang 本机跑纯 C 模块）**：
   - 为纯逻辑 C 模块编写轻量宿主测试（`test_c/`）：`mic_adpcm`（7 阶抗混叠 LPF + ADPCM 编解码闭环 SNR ≥ 25 dB + 槽池满载显式告警不删句中包）、`alarm_service` 排序/重复计算/跨 DST/离线 14 天恢复、`bus` 边界畸形 Tuple 校验。
3. **模拟器 Smoke 门禁（`pebble install --emulator emery`，仅限非声学流程）**：
   - 自动化验证冷启动无崩溃、5 频道切换、模拟 `PROMPT` 完整渲染、列表页超时错误态、退出/重进内存基线一致。**明确不得用于替代 STT 声学/BLE 验收。**
4. **真机必过门禁（Hardware Gate，见 §4.4，每里程碑必跑）**：
   - 严格执行 §4.4 门禁 1–4：4 组 12 条真机语料 + 取证 WAV 物理体检与人耳听检 + 复合指令双状态验证 + 连续 20 轮压测（录音/追问/取消/背光/勿扰）。

---

### 5.7 工作量与风险评估

#### A. 按模块工作量估算（单 AI 工程代理 + 真机配合节奏）

| 模块 | 新代码预估 LOC | 预估工作量 | 复杂度 | 说明 |
|---|---:|---:|---|---|
| Phase 0：基础设施（`bus`/`settings`/`transport`/`http`/`store`/`presets`） | ~1,400 | 0.5 天 | 中 | 契约定型是后续提速关键 |
| Phase 1（P0）：待机主页 + `voice_engine` + 抗混叠 `mic_adpcm` + PKJS `stt/*`（含取证）+ `quiet` | ~3,500 | 2–2.5 天 | **极高** | 重写 P0；含真机 WAV 取证调优与 A/B 门禁验收 |
| Phase 2：闹钟/计时/健康 + `intents/*` + `weather` + 列表/响铃/菜单 UI | ~3,800 | 1.5 天 | 中 | 业务规则清晰，旧测试向量可直接迁移 |
| Phase 3：AI `agent/runner` + 3 Providers + 工具集 + 新 `chat_window` & 卡片 | ~4,200 | 2 天 | **高** | 流式排版、惯性滚动、多轮工具交互 |
| Phase 4：新 Clay 设置页（含 WAV 取证面板）+ 诊断 + 可选扩展 | ~1,900 | 1 天 | 中低 | 视 §1.8 裁剪决策可缩至 0.5 天 |
| Phase 5：全量单测补齐 + 压测 + 真机全套验收 | ~1,600（测试） | 1 天 | 中 | 重点排查内存泄漏、长稳与真机 STT 复验 |
| **合计** | **~14.8k 业务 + ~3.6k 测试** | **约 8–8.5 天** | — | 比现版净减 ~40%+ 业务代码，STT 彻底可观测 |

#### B. Top 3 最高风险与缓解对策

1. **风险 1（最高 / P0）：真机 iPhone BLE 吞吐抖动与手腕 MEMS 声学特征导致 STT 持续不稳**
   - *表现*：若未拿到真机 WAV 就调参或沿用脆弱的启发式裁剪/AGC，极易重演 v0.3.15–v0.3.18“修短句炸长句”的恶性循环。
   - *对策*：Phase 1 **第一步先上线内建 WAV 取证能力**，先听清真机录下来的原始 WAV 再做任何声学参数决策；采用 7 阶抗混叠 LPF + 320 B 小包 + 24 KB 大缓冲 + 零破坏性手机端直通 WAV；必要时通过真机 A/B 测试对比方案 B（8 kHz G.711 μ-law）；死守 §4.4 真机门禁，绝不凭模拟器放行。
2. **风险 2：Pebble 有限堆内存（Emery App RAM 紧张）下新 `chat_window` 与 24 KB 语音槽池并发 OOM**
   - *表现*：多轮长对话（含卡片/图片）后再触发追问录音时，语音槽池申请与对话历史争抢堆内存。
   - *对策*：取消 `SessionWindow` 常驻死图层（立即省下数 KB）；`ChatSession` 内置显式内存上限与最老文本段优雅裁剪策略；槽池采用 325 B 独立小槽弹性分配（低至 16 槽 / 1.3 s 仍可降级运行，优先向 75 槽 / 6 s 满配靠拢）；录音前主动释放临时渲染缓存并在真机做 30 轮堆水位监控。
3. **风险 3：待机主页 UI 细节偏离或与 Pebble OS 麦克风隐私条冲突**
   - *表现*：重写 `home_window.c` 时若改动任意纵坐标或字号，会导致开麦时底部 36 px 隐私条遮挡 S-Meter 或画面跳动。
   - *对策*：直接以 `root_window.c:985-1304` 的精确像素坐标系为黄金规格冻结到 `ui/radio_hud.c` 与 `ui/home_window.c`，并分别在模拟器与真机比对「待机 / 录音 / 转写 / 中文 / 英文」5 张截图确认像素级一致。
