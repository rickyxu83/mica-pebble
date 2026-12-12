# Mica v0.4.10 / Mica v0.4.10

## 中文

**修复 / Fixes**

- 修复：采用「所有 Back 释放都标记成功退出」的方案，长按 Back 从任意页面退出都会回默认表盘，不再落到应用列表。该标志只在 App 真正退出时生效；短按在窗口内逐级返回行为不变，但短按到最后一步退出时也会统一回表盘。
- 自动退出继续通过 `APP_EXIT_ACTION_PERFORMED_SUCCESSFULLY` 回表盘；录音、识别和响铃中的安全中止与 v0.4.8/v0.4.9 保持一致。
- 若干 bug 修复 / Various bug fixes

**PBW SHA-256**

`c1b1b6317cb2320613c7189048d47177af2125b60d3d888b564a3876ad49cb30` — `mica-v0.4.10.pbw`

## English

**Fixes**

- Fixed: every Back release now marks a successful exit, so long-pressing Back from any page returns to the default watchface instead of the app list. The flag only applies when the app actually exits. Short-press navigation within the window stack is unchanged, while the final short-press that exits the app now also consistently returns to the watchface.
- Idle auto-exit continues to use `APP_EXIT_ACTION_PERFORMED_SUCCESSFULLY`; recording, transcription, and ringing cancellation behavior remains unchanged from v0.4.8/v0.4.9.
- 若干 bug 修复 / Various bug fixes

**PBW SHA-256**

`c1b1b6317cb2320613c7189048d47177af2125b60d3d888b564a3876ad49cb30` — `mica-v0.4.10.pbw`
