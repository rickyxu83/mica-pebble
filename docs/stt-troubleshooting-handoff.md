# Mica 语音识别故障排查交接文档

## 故障现象

手表（Pebble Time 2，iPhone 配对）上使用 Mica 原始麦克风语音识别时，出现以下症状：
- 录音约 1–2 秒后自动结束（用户未按中键、无通知打断）
- 手机端收到的音频时长远短于实际说话时长（如说 6 秒只收到 2.28 秒）
- Groq 返回的识别结果严重残缺（如"一个中文字幕""。""谢谢"等）
- 失败后回退到系统听写，系统听写也识别失败

## 环境

- 手表：Pebble Time 2 (emery)，SDK 4.44+
- 手机：iPhone（iOS，Pebble App 英文界面）
- Mica 版本：0.3.10（test43）
- STT 配置：Groq whisper-large-v3-turbo，language=zh，key 已验证有效
- 蓝牙：手机手表距离 < 1 米，无遮挡，无低电量模式

## 已完成的排查与结论

### 1. STT 服务端验证（通过）

- **SiliconFlow**：key 有效，接口正常，但冷启动 32 秒导致 Mica 12 秒单次超时掐断
- **Groq**：key 有效，接口正常，无冷启动（1.4–1.6 秒返回），速度符合预期
- 结论：服务端不是故障原因

### 2. 诊断链路修复（完成）

- 发现 iPhone WebView 禁用 localStorage，导致诊断日志无法持久化
- 修复：diagnostics.js 加内存兜底，index.js 同步写 clay.meta.userData，设置页优先读 userData
- 结果：诊断日志可正常记录和显示

### 3. 识别准确率问题排查（已定位）

通过诊断日志发现核心数据：
```
stt_upload: 73004B duration=2280ms speechChunks=16
stt_ok: 一个中文字幕。
```

- **duration 只有 1–2 秒**，而用户实际说话 6 秒
- **speechChunks 数量与 duration 匹配**（16 chunks ≈ 1 秒语音），说明音频数据在传输过程中大量丢失
- 结论：**BLE 音频上行丢包率超过 60%**，导致 Groq 收到的音频残缺，识别结果错误

### 4. 录音提前结束排查（部分定位）

- 已排除：用户按中键、通知打断、自动端点提前触发（speechChunks=5 < 6 阈值）
- 已修复：触摸屏幕不再提前结束录音（test42）
- 剩余问题：**手表显示录音 6 秒，手机只收到 2.28 秒**，说明 `audiostream` BLE 分包在 iPhone 上大量丢失

### 5. 音频丢包根因分析

- Pebble SDK 4.44 的 `mic_stream_to_phone` 原始麦克风流通过 BLE 分包传输（16 kHz 16-bit PCM）
- iPhone 的蓝牙栈对高频 BLE 小包有节流限制，导致音频分包大量丢失
- 这是**系统级问题**，Mica 无法通过降低采样率解决（SDK 固定 16 kHz）

## 已尝试的修复（未解决根本问题）

| 修复 | 效果 |
|---|---|
| 触摸屏幕不提前结束录音 | 排除误触，但丢包仍在 |
| 自动端点放宽到 3 秒 | 排除端点误触发 |
| 静音裁剪关闭 | 排除裁剪误伤 |
| 添加 stop reason 转发 | 确认非系统中断（FocusLost/Interrupted） |

## 当前状态

- 诊断链路已修复，可正常记录
- STT 服务端（Groq）验证通过
- **根本问题未解决：iPhone 上 Pebble 原始麦克风流 BLE 丢包严重**，导致音频残缺、识别失败

## 建议的下一步方案

### 方案 A：默认回退系统听写（推荐，快速）

iPhone 上 Pebble 的 `audiostream` 原始麦克风流不稳定，建议：
- 设置页 STT 默认改为「系统听写」而非 Groq
- Groq 保留为可选，但标注「iPhone 上原始麦克风流可能丢包，建议用系统听写」
- 系统听写（Dictation API）由 Pebble 官方维护，走不同的音频通道，更稳定

### 方案 B：本地缓存 + 丢包重传（复杂，根治）

实现协议：
1. 手表端缓存全部音频 chunk 到本地 buffer（6 秒约 192 KB，手表 RAM 可能不够）
2. 手机端收到 `audiostreamstop` 后校验总字节数与预期是否匹配
3. 不匹配时发送 `STT_RETRANSMISSION_REQUEST` 请求缺失的 chunk 序号
4. 手表端重传缺失 chunk，手机端拼接完整音频后再上传

风险：
- 手表 RAM 有限（约 128 KB），6 秒 192 KB 音频可能存不下
- 重传协议增加 BLE 往返，延迟更高
- 需要同时改手表 C 代码和手机 JS 代码

### 方案 C：降低音频码率（不可行）

Pebble SDK 固定 16 kHz 16-bit 采样率，无法修改。

## 关键代码位置

- 手机端 STT 管道：`app/src/pkjs/agent/stt.js`（audiostream 事件处理、WAV 封装、上传）
- 手表端录音控制：`app/src/c/converse/session_window.c`（prv_start_mic_stream、prv_finish_mic_stream、prv_mic_stopped_cb）
- 诊断日志：`app/src/pkjs/agent/diagnostics.js`
- 设置页：`app/src/pkjs/config.json` + `app/src/pkjs/custom_config.js`

## 测试包

- 最新：build/mica-test43.pbw（含 stop reason 转发）
- 完整测试历史：build/mica-test30 至 test43
