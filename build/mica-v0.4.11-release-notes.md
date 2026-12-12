# Mica v0.4.11 / Mica v0.4.11

## 中文

**修复 / Fixes**

- 回滚 v0.4.10 的 Back 退出原因方案：所有 Back 释放提前标记成功退出会破坏窗口内短按导航。现恢复短按逐级返回，自动退出仍使用 `APP_EXIT_ACTION_PERFORMED_SUCCESSFULLY` 回表盘。
- 修复闹钟/菜单页的 Back 注册顺序：改用 MenuLayer 原生返回导航，避免自定义 Back 被覆盖及固件断言，闹钟页短按可正常返回上一页。
- 长按落点说明：实测 Back raw 没有按下/释放回调，无法可靠区分长短按，因此本版放弃长按强制回表盘，不再用影响短按的方案硬凑。原生长按清理保持现状。
- 若干 bug 修复 / Various bug fixes

**PBW SHA-256**

`4d5420e04cc82da996d8f4740c1a3bda90164b031a6f805296b5cef8dd579c44` — `mica-v0.4.11.pbw`

## English

**Fixes**

- Rolled back v0.4.10's Back exit-reason policy: marking every Back release as a successful exit broke short-press navigation within the window stack. Short-press now returns one level normally, while idle auto-exit still uses `APP_EXIT_ACTION_PERFORMED_SUCCESSFULLY` to return to the watchface.
- Fixed Back registration in alarm/menu windows by restoring MenuLayer's native navigation, avoiding both an overridden Back handler and a firmware assertion. Short-press from the alarm page correctly returns to the previous page.
- Long-press destination: Back raw delivered no press/release callbacks in testing, so there is no reliable way to distinguish short and long presses. The forced-watchface attempt is abandoned rather than breaking short-press behavior again. Native long-press cleanup remains unchanged.
- 若干 bug 修复 / Various bug fixes

**PBW SHA-256**

`4d5420e04cc82da996d8f4740c1a3bda90164b031a6f805296b5cef8dd579c44` — `mica-v0.4.11.pbw`
