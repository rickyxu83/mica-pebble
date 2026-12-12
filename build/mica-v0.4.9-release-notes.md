# Mica v0.4.9 / Mica v0.4.9

## 中文

**修复 / Fixes**

- 修复：自动退出现在使用 `APP_EXIT_ACTION_PERFORMED_SUCCESSFULLY` 作为退出原因，超时退出会回到默认表盘，而不是受 App 打开位置影响的上一页面。普通短按返回不设置该标志，原有逐级返回行为不变。
- 说明：Back 短按与长按都会经过同一释放回调，当前公开 SDK 无法可靠区分它们并单独为长按设置退出原因。本次没有强制给所有 Back 操作设置成功退出原因，以免误改短按落点；原生长按的录音/响铃清理保持 v0.4.8 行为，真机落点仍需验证。
- 若干 bug 修复 / Various bug fixes

**PBW SHA-256**

`7565dbc7274506bc5686b98e99211b6bd9ea36a038455221b3704c049c08198a` — `mica-v0.4.9.pbw`

## English

**Fixes**

- Fixed: idle auto-exit now sets `APP_EXIT_ACTION_PERFORMED_SUCCESSFULLY`, so an inactivity timeout returns to the default watchface rather than whichever page the app was launched from. Ordinary short-press Back navigation does not set this flag and keeps its previous behavior.
- Note: short and long Back presses both reach the same release callback, so the public SDK cannot reliably distinguish them for a long-press-only exit reason. This build deliberately does not mark every Back action successful, which would incorrectly change short-press behavior. Native long-Back recording/ringing cleanup is unchanged from v0.4.8; the final long-press destination still needs on-watch verification.
- 若干 bug 修复 / Various bug fixes

**PBW SHA-256**

`7565dbc7274506bc5686b98e99211b6bd9ea36a038455221b3704c049c08198a` — `mica-v0.4.9.pbw`
