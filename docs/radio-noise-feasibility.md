# 调研报告：Mica 启动时能否从手表播放无线电杂音（Radio Static）？

## 结论先行

**结论：能（完全可行，无需替代方案，且无需额外权限）。**

1. **硬件成立**：当前 Mica 的唯一目标平台 `emery`（Core Devices / RePebble 推出的 **Pebble Time 2**）**内置物理扬声器**，由 SiFli `SF32LB52` SoC 音频 Codec 驱动。
2. **SDK 能力成立**：本机安装的 **Pebble SDK 4.44**（SDK 版本 `5.0x6e`）提供完整公开的 **Speaker API**，支持 **原始 PCM 流式播放（`speaker_stream_open/write/close`）** 与 **PCM 采样播放（`speaker_play_tracks` + `SpeakerSample`）**，可直接播放手表端程序化生成的无线电白噪/带通静噪，**不需要**在 `usesPermissions` 中申请任何额外权限。
3. **项目已有先例**：Mica 仓库内已存在实验性手表扬声器 PCM 播放模块 `app/src/c/util/speaker_audio.c`（用于 TTS 确认语播报），证明本机 SDK、编译链路与 `emery` 目标均原生支持 Speaker API。
4. **核心工程约束**：Mica 当前 `emery` 资源包占用 `244,922 / 256.0 KB`（剩余约 17 KB），因此**强烈建议手表端程序化实时/启动合成短 PCM 噪声（0 字节 `.pbpack` 资源增量）**，并严格遵守 `speaker_is_muted()` 静音/勿扰检查、控制克制音量（建议 `30–45 / 100`）以及避开 Quick Launch 立即听写和闹钟唤醒等冲突场景。

---

## 一、硬件核查：emery（Pebble Time 2）是否有扬声器？

**结论：有。**

| 维度 | 核查结果 | 可核查来源 |
|---|---|---|
| 目标平台 | `app/package.json` 中 `targetPlatforms` 仅为 `["emery"]` | `app/package.json` L59–L61 |
| 硬件配备 | Core Devices / RePebble 复刻版 **Pebble Time 2（代号 `emery`）** 配备**内置物理扬声器**（同时配备双 PDM 麦克风，含环境降噪副麦） | RePebble / Core Devices 官方规格与发布说明（`store.repebble.com`、`ericmigi.com`、`developer.repebble.com`） |
| 驱动芯片 | 由 **SiFli SF32LB52** SoC 内置音频 Codec 直接驱动 | Core Devices / PebbleOS 硬件文档 |
| 历史区分 | 2016 年原 Pebble 公司**未量产发售**的旧版 Pebble Time 2 原型机无扬声器；当前发售的新一代 `emery`（Pebble Time 2）与 `flint`（Pebble 2 Duo）均已配备内置扬声器 | `ericmigi.com` / RePebble 官方硬件说明 |
| 本仓实证 | Mica 仓库已实装面向 `emery` 的手表扬声器 PCM 播放模块（用于实验性 TTS 播报） | `app/src/c/util/speaker_audio.c`、`app/src/pkjs/agent/tts.js` |

> 注：若未来 Mica 扩展支持旧款无物理扬声器的平台（如 legacy `basalt` / `diorite` / `chalk` 等），SDK 文档明确说明无扬声器硬件上调用 `speaker_stream_open()` / `speaker_play_tracks()` / `speaker_play_tone()` 会直接返回 `false`，可安全静默降级。

---

## 二、SDK 能力核查：本机 Pebble SDK 4.44 公开音频输出 API

### 2.1 搜索范围与定位文件

已直接检索本机安装的 Pebble SDK 4.44（`/home/xu/.local/share/pebble-sdk/SDKs/4.44/sdk-core/pebble/emery/include/`）全部头文件以及 `pebble-tool` 权限定义：

- **主头文件**：`/home/xu/.local/share/pebble-sdk/SDKs/4.44/sdk-core/pebble/emery/include/pebble.h`（L8965–L9159，`@addtogroup Speaker`）
- **版本演进记录**：`/home/xu/.local/share/pebble-sdk/SDKs/4.44/sdk-core/pebble/emery/include/pebble_process_info.h`（L164–L171）：
  - `sdk.major:0x5 .minor:0x5e`（rev 97）：`Add Speaker API`
  - `sdk.major:0x5 .minor:0x5f`（rev 98）：`speaker_play_tone() now plays the exact frequency`
  - `sdk.major:0x5 .minor:0x61`（rev 100）：`Add speaker_is_muted() for system-wide speaker mute query`
  - `sdk.major:0x5 .minor:0x65`（rev 104）：`Expose speaker playback limits`
- **API 存在性宏**：`/home/xu/.local/share/pebble-sdk/SDKs/4.44/sdk-core/pebble/emery/include/pebble_sdk_version.h`（L544–L554）：导出了全部 11 个 `_PBL_API_EXISTS_speaker_*` 宏，可用于 `#if PBL_API_EXISTS(...)` 编译期保护。
- **权限清单验证**：`/home/xu/.local/share/uv/tools/pebble-tool/lib/python3.13/site-packages/pebble_tool/sdk/manifest_v2.py`（L14–L18）：Manifest v2 权限仅涵盖 `Internet`、`LocalNetwork`、`Location`、`Timeline`、`WatchMicrophone`（外加通知与 companion 相关权限），**调用 Speaker API 无需声明任何权限**。

### 2.2 头文件类型、常量宏与函数签名原文

以下内容**原文摘录**自 `/home/xu/.local/share/pebble-sdk/SDKs/4.44/sdk-core/pebble/emery/include/pebble.h`（L8978–L9158）：

```c
/** @brief Waveform used to synthesize a note. */
typedef enum {
  /** Sine wave. */
  SpeakerWaveformSine = 0,
  /** Square wave. */
  SpeakerWaveformSquare,
  /** Triangle wave. */
  SpeakerWaveformTriangle,
  /** Sawtooth wave. */
  SpeakerWaveformSawtooth,
  /** Number of waveforms. */
  SpeakerWaveformCount
} SpeakerWaveform;

/** @brief A single note in a sequence. */
typedef struct __attribute__((__packed__)) {
  /** MIDI note number (0-127, 60=C4). 0 = rest (silence). */
  uint8_t midi_note;
  /** SpeakerWaveform value. */
  uint8_t waveform;
  /** Note duration in ms (max 10000). */
  uint16_t duration_ms;
  /** Volume 0-127 (0 = use global volume). */
  uint8_t velocity;
  /** Reserved, set to 0. */
  uint8_t reserved;
} SpeakerNote;

/**
 * @brief PCM audio format for speaker streaming.
 *
 * Bit layout: bit0 = sample rate (0=8kHz, 1=16kHz), bit1 = bit depth (0=8-bit, 1=16-bit).
 * All formats are mono signed PCM (8-bit samples are signed [-128,127], not unsigned).
 */
typedef enum {
  /** 8kHz 8-bit signed (1 byte/sample) */
  SpeakerPcmFormat_8kHz_8bit = 0,
  /** 16kHz 8-bit signed (1 byte/sample) */
  SpeakerPcmFormat_16kHz_8bit = 1,
  /** 8kHz 16-bit signed little-endian (2 bytes/sample) */
  SpeakerPcmFormat_8kHz_16bit = 2,
  /** 16kHz 16-bit signed little-endian (2 bytes/sample) */
  SpeakerPcmFormat_16kHz_16bit = 3,
  /** Number of formats. */
  SpeakerPcmFormatCount
} SpeakerPcmFormat;

//! Speaker status
typedef enum {
  SpeakerStatusIdle = 0,
  SpeakerStatusPlaying,
  SpeakerStatusDraining,
} SpeakerStatus;

/** @brief Reason reported when speaker playback ends. */
typedef enum {
  /** Playback completed naturally */
  SpeakerFinishReasonDone = 0,
  /** Playback was stopped by the app */
  SpeakerFinishReasonStopped,
  /** Preempted by higher priority source */
  SpeakerFinishReasonPreempted,
  /** An error occurred */
  SpeakerFinishReasonError,
} SpeakerFinishReason;

typedef void (*SpeakerFinishedCallback)(SpeakerFinishReason reason, void *ctx);

/** @brief A raw PCM sample that can be pitch-shifted when played by a track. */
typedef struct {
  const void *data;
  uint32_t num_bytes;
  SpeakerPcmFormat format;
  uint8_t base_midi_note;
  bool loop;
} SpeakerSample;

typedef struct {
  const SpeakerNote *notes;
  uint32_t num_notes;
  const SpeakerSample *sample;
} SpeakerTrack;

#define SPEAKER_MAX_NOTES 256
#define SPEAKER_MAX_TRACKS 4
#define SPEAKER_MAX_SAMPLE_BYTES_TOTAL (16 * 1024)

bool speaker_play_notes(const SpeakerNote *notes, uint32_t num_notes, uint8_t volume);
bool speaker_play_tracks(const SpeakerTrack *tracks, uint32_t num_tracks, uint8_t volume);
bool speaker_play_tone(uint16_t frequency_hz, uint32_t duration_ms, uint8_t volume,
                       SpeakerWaveform waveform);
bool speaker_stream_open(SpeakerPcmFormat format, uint8_t volume);
uint32_t speaker_stream_write(const void *data, uint32_t num_bytes);
void speaker_stream_close(void);
void speaker_stop(void);
void speaker_set_volume(uint8_t volume);
SpeakerStatus speaker_get_status(void);
void speaker_set_finish_callback(SpeakerFinishedCallback cb, void *ctx);
bool speaker_is_muted(void);
```

### 2.3 对“无线电杂音”需求的直接含义

- `SpeakerWaveform` 仅支持正弦/方波/三角/锯齿波，**不含内置 Noise 噪声波形**，因此 `speaker_play_tone` 与纯波形 `speaker_play_notes` 无法做出真正的无线电“沙沙”白噪声。
- 但 SDK 提供了两条 **原生原始 PCM 播放通道**，完全满足任意噪声波形输出：
  1. **`speaker_play_tracks()` + `SpeakerSample`**：传入一块有符号单声道 PCM 缓冲区（最大 `SPEAKER_MAX_SAMPLE_BYTES_TOTAL = 16 KiB`），单次调用异步播放。
  2. **`speaker_stream_open()` + `speaker_stream_write()` + `speaker_stream_close()`**：打开 PCM 流后按块写入缓冲区（与现有 `speaker_audio.c` 相同路径）。

---

## 三、替代通道评估（适用于静音/勿扰或无扬声器降级场景）

虽然 `emery` + SDK 4.44 已原生具备扬声器播放能力、**无需用替代方案充当主方案**，但针对系统静音（`speaker_is_muted() == true`）或未来兼容无扬声器旧设备，评估各替代通道如下：

| 替代通道 | 可行性与体验评估 | 硬性限制 |
|---|---|---|
| **振动马达（`Vibes` API）** | **仅适合作为静音时的触觉点缀，无法模拟真实“滋滋/沙沙”杂音**。`pebble.h` L8932–L8961 提供 `vibes_enqueue_custom_pattern(VibePattern)`，单位为毫秒整数（`uint32_t`，单段最大 10000 ms）。Mica 首页切频道 `prv_radio_detent_click()` 已用 15 ms 单脉冲模拟旋钮咔哒手感。 | 1. 机械马达启停物理惯性约 **15–30 ms**，低于 ~10–15 ms 往往不起振或只发出微弱敲击，无法调制出 kHz 级宽带噪声频谱；<br>2. 振动听感为 150–250 Hz 低频嗡鸣而非高频白噪，密集短脉冲容易发麻且更耗电；<br>3. API 注释明确提醒持续振动会显著耗电且同一时刻若有进行中的振动新调用会被忽略。 |
| **手机端（pkjs）播放** | **不推荐，且不符合“手表发声”目标**。 | 1. **声音从手机扬声器出，不是手表出**，脱离手腕电台临场感；<br>2. pkjs 运行在 Pebble App 的受限后台 JS 沙盒中，并非前台 WebView，缺乏可靠的 Web Audio / `<audio>` 能力，iOS 后台音频策略也会拦截未激活的播放；<br>3. 需经过 BLE AppMessage 往返，启动延迟和断连场景不可控。 |
| **其他通道（蓝牙音频 / 系统音效）** | **不可行**。 | Pebble 手表不支持作为手机 A2DP/HFP 音频接收端；PebbleOS 也未暴露可供第三方 App 替换或触发的自定义系统音效接口。 |

**小结**：在 `emery` 上应直接使用 **手表原生 Speaker API**；静音模式下可直接保持静默（或可选配极轻的 15 ms 旋钮触觉脉冲，视产品偏好而定）。

---

## 四、实现要点草案（仅方案设计，不涉及代码修改）

### 4.1 杂音生成方式：强烈建议手表端程序化合成（零资源占用）

当前 `emery` 构建统计（v0.3.12 实测）：
- **资源包（`.pbpack`）**：`244,922 / 256.0 KB`（**仅剩 ~17.2 KB**，空间紧张）
- **RAM 占用**：`82,016 / 128.0 KB`（可用堆 `49,056 B`）

因此**不要**把预录 WAV/PCM 打入 `app/resources/`，而应在手表端按需生成：
- **格式选择**：`SpeakerPcmFormat_8kHz_8bit`（8 kHz、8-bit 有符号单声道 `int8_t` `[-128, 127]`，每字节 1 个采样点，1 秒仅 8 KB，300 ms 仅 **2,400 字节**）。对讲机/短波电台有效带宽本就在 300 Hz–3.4 kHz，8 kHz 采样率（奈奎斯特 4 kHz）天然带有复古电台带宽感，且数据量仅为 `16kHz_16bit` 的 1/4。
- **合成算法（纯定点整数运算，无浮点开销）**：
  1. 用 32-bit `xorshift32` / LFSR 生成均匀伪随机白噪声；
  2. 叠加简单 1 阶高通 + 1 阶低通整数差分滤波（模拟 ~700 Hz–3.2 kHz 对讲机中高频“沙沙”静噪质感，去掉闷响低频与直流偏置）；
  3. 叠加包络（Envelope）：前 **25–40 ms** 快速淡入（避免 DAC 阶跃“啪”爆音），中段 **150–220 ms** 稳态静噪（可随机点缀 1–2 个极短幅度起伏模拟信道波动），尾段 **40–60 ms** 快速收尾淡出（模拟电台 Squelch 静噪门“嚓”一下关断的收声感）；
  4. 峰值幅度控制在满量程的 ~45%–60%（留出余量避免小扬声器削波破音）。
- **播放 API 选择**：
  - **首选尝试 `speaker_play_tracks()` + 单 `SpeakerSample`**：一次性分配约 `2.0–2.8 KB` 缓冲区（远小于 `SPEAKER_MAX_SAMPLE_BYTES_TOTAL = 16 KB`），填好采样后设 `base_midi_note = 60`、`note.midi_note = 60`（1:1 原始速率不移调）、`loop = false`，单次非阻塞调用交给内核播完，在 `speaker_set_finish_callback()` 中释放缓冲区。*(注：落地前需在真机/模拟器实测确认内核是复制 sample 还是持指针异步读，以及确认与 `speaker_audio.c` 共用回调时的清理顺序。)*
  - **稳妥备选 `speaker_stream_open()` + `speaker_stream_write()` + `speaker_stream_close()`**：与现有 `speaker_audio.c` 共享同一条已验证的底层流式链路；由于内部 ring buffer 容量有限且 `speaker_stream_write()` 可能短写（返回 `< num_bytes`），可配合 `AppTimer` 每 ~20–30 ms 实时生成并写入 256–512 字节块（仅需 256–512 B 栈/小缓冲区，连 2.4 KB 堆分配都省掉），写满目标总字节后调 `speaker_stream_close()` 异步播完。

### 4.2 时长建议

- **推荐总时长：220–320 ms（约 0.25–0.3 秒）**。
  - `< 120 ms`：听感像电流爆音/按键误响，缺乏电台调频辨识度；
  - `220–320 ms`：正好匹配 Radio LCD 主界面弹出动画节奏（`mica_animate_window_push`），有明确“打开对讲机静噪门”的仪式感，又不拖慢操作；
  - `> 500 ms`：在安静室内或频繁打开 Mica 时会显得冗长扰人。

### 4.3 触发时机与冲突规避

- **建议触发点**：**仅冷启动进入首页（`RootWindow` 首次加载 / `main()` 正常启动路径）播放一次**。
  - **不要**绑在 `app_focus_service` 或每次 `RootWindow` `appear` 上——否则每次从子菜单返回、系统听写结束、或通知覆盖消失都会再响一遍，体验极差。
- **必须跳过播放的场景**：
  1. `alarm_manager_maybe_alarm()` 闹钟/计时器触发唤醒时（不抢占闹钟提示音）；
  2. `must_present_consent()` 首次引导页阶段；
  3. `launch_reason() == APP_LAUNCH_QUICK_LAUNCH` 直接进入对话/听写时（紧接着要打开麦克风 `mic_adpcm` 或系统 `DictationSession`，避免扬声器外放被麦克风录进去或与音频子系统竞争）；
  4. 用户刚触发录音（长按 PTT / 进入 `SessionWindow` 录音）或收到手机 TTS（`AUDIO_OUT_START`）时，应先调用 `speaker_stop()` 立即打断尚未播完的启动杂音，避免冲突。
- **设置项建议**：在设置页提供开关（例如“启动电台静噪音效”），方便不想出声的用户独立关闭（而不必全局把手表静音）。

### 4.4 音量与系统设置的关系

- **系统静音 / 勿扰（Quiet Time）**：SDK 明确规定 `speaker_is_muted()` 反映「设置 → 声音与触感」的常驻静音以及「勿扰时间 Quiet Time」的临时静音，**App 无法覆写静音**。启动播放前必须先判定 `if (speaker_is_muted()) return;`，静音时直接跳过合成与开流。
- **建议播放音量**：`30–45`（API 范围 `0–100`）。白噪声能量铺满整个频带，主观响度远高于同等峰值的语音（`speaker_audio.c` 的 TTS 设为 `85`），如果杂音也用 80+ 音量在办公室/夜间会非常刺耳。具体数值需在 Pebble Time 2 真机上按实际腔体频响试听校准。
- **抢占与生命周期**：更高优先级系统音频会通过 `SpeakerFinishReasonPreempted` 抢占，应用退出（`prv_deinit()`）前应调用 `speaker_stop()` 确保不遗留播放。

### 4.5 包体积、内存与电量影响评估

| 资源维度 | 预计影响 | 说明 |
|---|---|---|
| **`.pbpack` 资源包体积** | **0 B**（程序化合成） | 不消耗剩余仅 ~17 KB 的资源上限；若改存 300 ms 8kHz 8-bit 静态资源文件则占 ~2.4 KB |
| **代码体积（`.bin`）** | **+1 ~ 1.5 KB** | xorshift + 1 阶滤波 + 包络 + Speaker 调用封装，体积极小 |
| **运行期堆内存（RAM）** | **0.5 KB（流式）或 ~2.4 KB 瞬时（Sample）** | 相对当前 `49 KB` 可用堆几乎无压力，播完即释放 |
| **电量消耗** | **极低（可忽略）** | 仅冷启动驱动 Codec/扬声器 0.25–0.3 秒且处于低音量，远低于一次蓝牙语音上行或数秒背光，对数周续航几乎无感 |

### 4.6 SDK 音频格式与时长限制汇总（以本机 SDK 4.44 头文件为准）

- **支持的 PCM 格式（全部为单声道有符号）**：
  - `SpeakerPcmFormat_8kHz_8bit`（1 B/sample，有符号 `[-128, 127]`）
  - `SpeakerPcmFormat_16kHz_8bit`（1 B/sample，有符号 `[-128, 127]`）
  - `SpeakerPcmFormat_8kHz_16bit`（2 B/sample，有符号小端）
  - `SpeakerPcmFormat_16kHz_16bit`（2 B/sample，有符号小端）
- **明确暴露的数值上限**（`pebble.h` L8997–L9111）：
  - `speaker_play_tone` 单音时长上限：`10000 ms`
  - `SpeakerNote.duration_ms` 单音符时长上限：`10000 ms`
  - `SPEAKER_MAX_NOTES`：`256`
  - `SPEAKER_MAX_TRACKS`：`4`
  - `SPEAKER_MAX_SAMPLE_BYTES_TOTAL`：`16 * 1024`（16 KiB，所有 track 采样总字节上限）
- **流式接口限制**：`speaker_stream_open` / `speaker_stream_write` 头文件未设硬编码总时长上限，但受内核 ring buffer 大小约束，`speaker_stream_write()` 返回实际接收字节数（缓冲满时会小于请求值或返回 0），应用需处理分块/重喂，并在写完后调用 `speaker_stream_close()`（等待异步排空）或 `speaker_stop()`（立即中断）。
- **API 兼容性保护**：建议用 `#if PBL_API_EXISTS(speaker_stream_open)` / `#if PBL_API_EXISTS(speaker_is_muted)` 包裹，并在 `speaker_stream_open()` / `speaker_play_tracks()` 返回 `false` 时静默忽略。
- **模拟器与真机差异**：QEMU `emery` 虽支持 `-audio driver=sdl` 可验证通路与基本听感，但手表微型扬声器的腔体谐振、高频衰减与实际响度只能在 Pebble Time 2 真机上最终定音。
