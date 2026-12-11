# Mica 多轮对话后云端识别劣化——只读累积点审计

- 范围：当前工作区（v0.4.7 开发态）C 采集/DSP → BLE → PKJS 拼 WAV/上传 → 对话历史。
- 方法：逐文件静态审计；未改代码、未构建、未提交。
- 重要边界：代码能证明状态是否复位和机制是否可能存在，**不能代替真机逐轮 WAV、丢包、堆和原始转写测量**。

## 一、结论先行

**没有找到一个新的、随轮数无界累积且可直接解释“从第 N 轮开始持续云端错识别”的代码缺陷。** v0.4.4 的 75 槽常驻池仍完整；ADPCM/DSP、轮次序号、assembler、WAV 和请求代次均有明确复位或淘汰边界；STT 请求也没有携带聊天历史。

当前优先级最高的两个方向是：

1. **先分离“原始云端转写劣化”与“LLM 对话被历史带偏”。** 后续 LLM 请求确实携带当前 thread 最近 6 轮用户/助手文本，错误轮次可继续锚定对话，但这些历史不进入 STT 请求。若作者看到的是助手行为而不是 `stt_ok` 原始转写，机制完全不同。
2. **若原始转写本身持续出错，优先测少量 BLE 缺块。** assembler 会把缺块补零；仅当缺失比例 >15% 或手表明确报告 dropped 时才拒绝上传。少量缺块可能在不报错的情况下削掉音节，且现有代码没有按轮丢块趋势数据，需真机测量确认。

其他堆、取证上传和传输队列均有共享资源竞争的可能，但当前证据只能列为条件性嫌疑，不能认定为根因。

---

## 二、三档结论总表

| 档位 | 结论 | 直接证据 |
|---|---|---|
| **坐实** | 75 槽只在引擎初始化分配，每轮复用；没有按轮 slot malloc/free 混入 | `app/src/c/audio/mic_capture_tx.c:66-109,347-379` |
| **坐实** | 每轮 `s_tx` 清零且 `dsp_init` 再清零 DSP；ADPCM pred/idx、FIR/HPF、抽取相位和 nibble 状态不跨轮 | `mic_capture_tx.c:347-379`、`app/src/c/audio/dsp_codec.c:62-70`、`dsp_codec.h:27-46` |
| **坐实** | 长按首页与短按追问最终走同一 `prv_open_mic_now()` 和连续预录路径，没有另一套预录缓冲 | `home_window.c:535-542`、`chat_window.c:504-521`、`voice_engine.c:246-275` |
| **坐实** | C 聊天内容会增长，但受 12 项、每项 1024 B 上限约束；PKJS 每 thread 受 6 轮上限约束，不是无界增长 | `chat_service.h:8-9`、`chat_service.c:43-61,74-87`、`agent/history.js:7-8,20-46` |
| **坐实** | STT prompt 不含历史转写；Whisper/Gemini 上传为当前 WAV + 静态/用户配置 prompt | `stt/client.js:73-86,133-168,188-214` |
| **嫌疑** | 少量 BLE 缺块补零后仍上传，可能削字且不触发 `ble_drop` | `stt/assembler.js:142-162,201-204,228-233` |
| **嫌疑** | 最近 6 轮错误上下文可能让 LLM 持续沿错误主题回答，容易被误认为 STT 持续劣化 | `agent/history.js:20-46`、`agent/runner.js:38-55,72-85,102` |
| **嫌疑** | 真机堆高水位/碎片和每轮 326 B wire 分配可能影响 SDK 音频路径；但代码上的显式失败应是 fallback，不是错误转写 | `mic_capture_tx.c:368-371`、C 历史上限同上 |
| **嫌疑** | 开启取证/LAN 上传时，异步上传及持久化可能竞争 JS 网络/事件循环；默认路径不能据此定罪 | `stt/forensic.js:141-181,189-198` |
| **排除** | ADPCM 状态、预录缓冲、音频序号、WAV assembler 跨轮残留 | 见第三至五节逐项证据 |
| **排除** | 正常多轮下 STT 与 LLM 请求任意叠加、相互携带上下文；chat busy 会阻止下一轮录音 | `chat_window.c:504-521`、`agent/runner.js:38-55` |
| **排除** | 监听器/回调按轮无限注册（现有清理路径覆盖正常结束、取消、销毁） | `mic_capture_tx.c:114-132`、`chat_service.c:206-218`、`chat_window.c:620-634` |

---

## 三、表端 C 逐项审计

### 1. 麦克风 75 槽常驻池——**排除该退化机制**

**证据：**

- 池只在 `mic_tx_pool_init()` 分配，且 `s_pool_cap > 0` 直接返回：`mic_capture_tx.c:66-96`。
- 只在 `mic_tx_pool_deinit()` 释放：`mic_capture_tx.c:98-106`；引擎 deinit 才调用，见 `voice_engine.c:391-400`。
- 每轮 `mic_tx_start()` 仅把 `s_pool[i]` 指针赋给本轮 ring，容量直接取 `s_pool_cap`：`mic_capture_tx.c:347-366`。
- 每轮 cleanup 只清指针，不释放池槽：`mic_capture_tx.c:114-132`。
- 唯一每轮麦克风相关小分配是 `tx_wire_buf = malloc(326)`，cleanup 释放：`mic_capture_tx.c:368-371,127-130`。

**槽位/溢出语义：**

- `ring_count` 入队递增、ACK 出队递减：`mic_capture_tx.c:187-201,317-323`。
- 每轮 `memset(&s_tx, 0, ...)`，所以 `next_seq/chunks_sent/dropped_chunks/ring_count` 全部从 0 开始：`mic_capture_tx.c:347-353`。
- 满池不会静默覆盖旧音频，而是 `dropped_chunks++` 并中止本轮：`mic_capture_tx.c:187-195`。
- flush 日志输出本轮 sent/dropped：`mic_capture_tx.c:230-240`。

**结论：**v0.4.4 的按次分配退化没有重新出现。静态代码也没有槽位随轮泄漏路径。真机是否发生 BLE 背压仍需看每轮 high-water/dropped，不能只看容量常量。

### 2. ADPCM / DSP 状态——**排除跨轮污染**

**证据：**

- 每轮先清零整个 `s_tx`，随后调用 `dsp_init(&s_tx.dsp, codec)`：`mic_capture_tx.c:347-379`。
- `dsp_init()` 对整个 `MicaDspState` 再 `memset`：`dsp_codec.c:62-70`。
- 因此 `ima_pred/ima_idx`（`dsp_codec.h:37-38`）、FIR/HPF 历史、DC seed、抽取相位、nibble staging、VU floor/ceil 都重置。
- 每个新 chunk 的序号由本轮 `next_seq` 产生，包头记录当前 pred/step，payload_len 从 0 开始：`dsp_codec.c:265-276`。
- 旧 payload 超出本轮 `payload_len` 的部分不会序列化：`dsp_codec.c:365-386` 的写入长度计算与 memcpy。

**结论：**不存在上一轮 ADPCM predictor/step index 或预录音频进入下一轮的路径。

### 3. 预录与 PTT 路径——**排除“两套缓冲残留”**

- 首页长按调用 `voice_engine_start(false)`：`home_window.c:535-542`。
- 追问短按在 VoiceStateIdle 且非 chat busy 时调用 `voice_engine_start(true)`：`chat_window.c:504-521`。
- 二者都进入同一 `prv_open_mic_now()`，随后同一个 `mic_tx_start()`、同一个连续 pre-roll timer：`voice_engine.c:246-275`。
- `prv_preroll_done_cb()` 只改变 UI 状态，不重启 mic、不 flush：`voice_engine.c:182-190`。
- 参数差别是 `engage_quiet`，不是音频缓冲或 codec 状态。

**结论：**没有追问专用的第二套预录缓冲，也没有跨轮预录拼接。

### 4. 回调、定时器、订阅与 C 聊天堆——**排除无界累积；坐实有界高水位**

**清理证据：**

- mic cleanup 取消 tx timer、注销 outbox、释放 wire buffer：`mic_capture_tx.c:114-132`。
- voice engine 集中取消 probe/vibe/pre-roll/sec/level/STT timers：`voice_engine.c:60-67`。
- observer 是替换式 `s_obs = *obs`，不是追加列表：`voice_engine.c:408-415`。
- ChatSession destroy 取消 tx timer、注销 inbox、释放全部 item 文本：`chat_service.c:206-218`。
- ChatWin unload 取消 scan/timeout/notice、退 tick、销毁 dictation/session/layers：`chat_window.c:620-634`。

**聊天堆证据：**

- `MICA_CHAT_MAX_ITEMS = 12`、`MICA_CHAT_MAX_TEXT = 1024`：`chat_service.h:8-9`。
- 第 13 项开始释放最老项并平移：`chat_service.c:43-53`。
- assistant append/realloc 到 1024 即停止：`chat_service.c:74-87`。

**结论：**正常路径没有按轮监听器泄漏。堆占用会在前若干轮上升并达到高水位，但代码上有界，不支持“第 N 轮后仍无限单调下降”。高水位是否造成固件音频驱动问题只能测量，且当前音频失败显式分支应表现为 `MicTxErrNoMemory`/系统回退，而非稳定返回错误文字。

---

## 四、BLE 与轮次状态

### 5. 序号、缓冲、丢块——**状态复位已排除；少量缺块补零列为嫌疑**

**已排除的累积点：**

- `next_seq` 每轮清零，chunk seq 从 0 重新编号：`mic_capture_tx.c:347-353`、`dsp_codec.c:265-276`。
- ring head/tail/count 每轮 cleanup 清零：`mic_capture_tx.c:114-132`。
- PKJS 收到 VOICE_START 后新建 assembler：`stt/pipeline.js:153-169`。
- assembler 的 `bySeq/rxCount/crcErrors/dupes` 都是该对象内的新变量：`stt/assembler.js:102-109`。
- 新轮会 abort 旧上传并递增 generation；旧回调不能落入新轮：`stt/pipeline.js:28-38,93-108`。

**仍存在、但需测量才能定罪的机制：**

- 缺 seq 会创建全零 chunk：`stt/assembler.js:142-162`。
- `dropRatio > 0.15` 或 `watchDropped > 0` 才拒绝；缺失不超过 15% 且无手表 dropped 时仍继续：`stt/assembler.js:201-204,228-233`。
- 因而“手机端少收到若干包”与“手表明确 ring overflow dropped”不同：前者可能被补静音后照常上传，后者直接拒绝。

**结论：**没有序号/缓冲区随轮累积，但**少量补零可能在表面正常上传的情况下损伤词内容**。是否随轮增加只能靠每轮 `missingSeqs/crcErrors/dupes` 与背压计数证明。

---

## 五、PKJS WAV、请求、历史与事件循环

### 6. WAV 拼装和闭包——**排除按轮残留**

- finalize 前将 `s_active` 置空，旧 assembler 不再接收新包：`stt/pipeline.js:69-74`。
- 成功、错误、取消和新 VOICE_START 都会清结果 timer/abort 或使 generation 失效：`stt/pipeline.js:28-67,93-123,153-155,205-209`。
- `encodeWav()` 每轮创建新的 `Uint8Array(44 + dataBytes)`：`stt/assembler.js:68-99`。
- 缺块数组、fade 输出和 WAV 都只被本轮 finalize/上传闭包引用，完成后没有全局追加保留。
- 取证 WAV 是独立留存路径，最多 3 条：`stt/forensic.js:8-14,141-156`，不是无限累积。

**结论：**没有发现旧 WAV 被拼入新 WAV 或每轮闭包永久留存的代码路径。

### 7. STT 是否携带历史——**明确排除**

- `resolvePrompt()` 只返回固定简体提示 + 用户静态 `stt_prompt`，没有读取 history：`stt/client.js:73-86`。
- Whisper form fields 只有 model/temperature/language/prompt，音频为本次 `wavBytes`：`stt/client.js:188-214`。
- Gemini instruction 也只由语言、静态提示和当前音频 base64 构成：`stt/client.js:141-168`。
- 多轮历史只在 LLM `history.buildMessages()` 使用：`agent/history.js:41-50`、`agent/runner.js:38-55`，与 STT client 没有调用关系。

**结论：**“Whisper 因越聊越长的 prompt 而越偏”在当前源码中不成立。

### 8. 历史、内存与事件循环——**直接 STT 累积排除；两个条件性嫌疑保留**

**有界事实：**

- 每 thread 最多 6 轮，最多 20 threads：`agent/history.js:7-8,20-38`。
- tool 循环最多 3 轮：`agent/runner.js:14,52-85`。
- chat busy 时 Select 不启动下一轮录音：`chat_window.c:504-521`，所以正常对话不会让下一次 STT 与尚未完成的 LLM 对话任意并发。
- 诊断事件最多 120：`core/diagnostics.js:5-9,38-55`。
- 取证 ring 最多 3：`stt/forensic.js:8-14,152-155`。

**嫌疑 A——LLM 历史锚定（与原始 STT 无关）：**

- `buildMessages()` 把最近 6 轮 user/assistant 全带入下一次 LLM：`agent/history.js:41-50`。
- 错误转写及其回答可形成连续错误上下文；system prompt 还要求模型“纠正明显语音识别错字”（`agent/prompt.js:20-27`），可能让表面看起来像在持续“编造识别”。
- 只有比较 `stt_ok` 原始文本与最终助手/本地意图，才能区分此机制。

**嫌疑 B——取证/队列背压：**

- 开启 LAN 取证时，每轮可额外发起独立 HTTP 上传：`stt/forensic.js:141-181`，该请求不受 chat busy 统一调度。
- `updateLatestResult()` 还会同步持久化最新 WAV/base64：`stt/forensic.js:189-198`。
- 这些操作默认不应解释错识别，但慢 LAN、频繁 base64/localStorage 或失败重试可能造成网络/事件循环竞争，必须按配置和耗时验证。

---

## 六、嫌疑项的最小测量方案（仅方案，不实现）

### 优先级 1：先建立逐轮“真值分层”，不要只看最终回答

每轮按同一 `round_id` 对齐保存：

1. C：`pool_cap`、ring high-water、`next_seq`、`chunks_sent`、`dropped_chunks`、flush ok；
2. PKJS assembler：`rxChunks`、`expectedChunks`、`missingSeqs`、`crcErrors`、`dupes`、`watchDropped`、`totalSamples/wavMs`；
3. 上传前：WAV 字节数、SHA-256、RMS/peak/clipping；
4. 云端原始响应文本；
5. T2S 后文本；
6. 本地意图结果或 LLM 最终回答。

**判读：**

- WAV 已缺字/波形改变 → 采集/BLE/拼装问题；
- WAV 稳定而原始 STT 改变 → 云端/音频内容/配置问题，不是历史或 JS 闭包；
- 原始 STT 正确而意图/助手持续偏 → LLM 历史/意图问题，不是录音链。

### 优先级 2：验证“少量缺块补零”是否随轮增加

- 同一音源连续 10–20 轮，记录上述每轮 missing/drop 计数和 `ring_count` 高水位。
- 同时计算 `sent wire bytes = Σ(6 + payload_len)` 与 `asm.totalSamples` 的期望关系，以及实际上传 WAV 字节数。
- 标记缺块落在句首、句中还是句尾，并将缺块区间与错字位置对齐。
- 若 missing 不随轮增加且 WAV 逐段频谱稳定，则排除该嫌疑；若第 N 轮开始 missing 增长且转写同步崩坏，才有因果证据。

### 优先级 3：分离 LLM 历史锚定

对同一批 WAV 做两组对照：

- A：沿用含错误轮的 thread；
- B：新 thread/清空该 thread 历史，但保持 STT provider、prompt、模型和音频完全相同。

**判读：**若原始 STT 一样而 B 的助手恢复正常，根因在对话历史，不在 STT。若原始 STT 本身仍持续错，排除该解释。

### 优先级 4：堆与资源背压

每轮录音开始/结束记录：

- 系统现有 Heap Usage Used / Still allocated；
- 若 SDK 可提供，再记录 largest free block/碎片指标；
- mic pool capacity、`tx_wire_buf` 分配是否失败、bus inbox/outbox 已注册槽位数；
- PKJS 活跃 STT/LLM/取证请求数、transport queue 长度、HTTP 耗时及事件循环延迟。

分别跑取证关闭、仅本地留存、LAN 慢上传三组。

**判读：**只有堆/队列变化与 WAV 或缺块同步劣化才支持资源因果。仅出现分配失败并回退系统听写，不支持“云端稳定编造错误文本”。

---

## 七、最终判断

当前源码审计**没有坐实新的无界累积根因**。v0.4.4 的常驻池修复仍成立，ADPCM/DSP/序号/pre-roll/WAV/请求状态均有明确跨轮边界，STT 也不携带聊天上下文。

下一步不要先改 buffer 或 prompt。最有信息量的实验是：**同一音源逐轮对比 WAV 与 missing/drop 指标，并同时保存原始 STT 和最终助手输出。** 少量 BLE 缺块补零是最直接的音频链嫌疑；最近 6 轮历史锚定是最直接的“看似持续识别劣化”嫌疑。其他堆、取证上传和队列问题必须等测量显示与音频损伤同步后才能升级为根因。
