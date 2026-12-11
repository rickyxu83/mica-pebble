# Mica v0.4.8 / Mica v0.4.8

## 中文

**功能与修复 / Features & Fixes**

- 新增：App 内长按返回键直接退出到表盘，短按仍逐级返回；录音、识别和响铃退出时会安全中止并清理麦克风、声音与震动。
- 增强：现有「待机自动返回表盘」改为全局空闲退出，提供关闭、30 秒、1 分钟、1 分半、2 分钟、3 分钟档位，默认 30 秒。任意按键、页面切换和结果显示都会重置计时；录音、识别、LLM 对话、系统听写和响铃期间不会退出。
- 合并：闹钟与计时器共用「提醒震动」设置；老配置取原闹钟震动值。响铃提示音仍是独立开关。
- 新增：Clay 配置页跟随手机系统深色模式，浅色样式保持不变。
- 若干 bug 修复 / Various bug fixes

**PBW SHA-256**

`557c2ecc8c3f4c9d61c729af5ffdcac3fef63038a9e4c7d20cdcbc7d8ad899ed` — `mica-v0.4.8.pbw`

## English

**Features & Fixes**

- Added: long-press Back anywhere in the app exits directly to the watchface, while short-press keeps the existing step-by-step navigation. Recording, transcription, and ringing are cancelled cleanly without leaving the microphone, sound, or vibration active.
- Enhanced: the existing “Standby Auto-Exit” setting now works globally, with Off / 30 seconds / 1 minute / 1.5 minutes / 2 minutes / 3 minutes (default 30 seconds). Buttons, page changes, and results reset the idle timer; recording, STT/LLM processing, system dictation, and ringing never count as idle time.
- Consolidated: alarms and timers now share one “Reminder Vibration” setting. Existing users inherit their previous alarm vibration. Ringtone Sound remains a separate switch.
- Added: the Clay configuration page follows the phone’s system dark mode while preserving the existing light appearance.
- 若干 bug 修复 / Various bug fixes

**PBW SHA-256**

`557c2ecc8c3f4c9d61c729af5ffdcac3fef63038a9e4c7d20cdcbc7d8ad899ed` — `mica-v0.4.8.pbw`
