/*
 * Copyright 2025 Google LLC
 * Modified in 2026 for Mica.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

#pragma once

#include <pebble.h>

typedef enum {
  QuickLaunchBehaviourConverseWithTimeout = 1,
  QuickLaunchBehaviourConverseForever = 2,
  QuickLaunchBehaviourHomeScreen = 3,
} QuickLaunchBehaviour;

typedef enum {
  ThemeColourLavender = 1,
  ThemeColourCeleste = 2,
  ThemeColourMint = 3,
  ThemeColourMelon = 4,
} ThemeColour;

typedef enum {
  RecBacklightColorRed = 1,
  RecBacklightColorGreen = 2,
  RecBacklightColorAmber = 3,
} RecBacklightColor;

typedef enum {
  VibePatternSettingReveille = 1,
  VibePatternSettingMario = 2,
  VibePatternSettingNudgeNudge = 3,
  VibePatternSettingJackhammer = 4,
  VibePatternSettingStandard = 5,
} VibePatternSetting;

void settings_init();
void settings_deinit();
QuickLaunchBehaviour settings_get_quick_launch_behaviour();
VibePatternSetting settings_get_alarm_vibe_pattern();
VibePatternSetting settings_get_timer_vibe_pattern();
bool settings_get_should_confirm_transcripts();
ThemeColour settings_get_theme_colour();
RecBacklightColor settings_get_rec_backlight_color();
void settings_apply_backlight_color(uint8_t intensity);
int settings_get_idle_exit_timeout();
int settings_get_ui_language();
bool settings_get_use_system_cjk_font();
bool settings_get_quiet_listen();
bool settings_get_stt_enabled();
bool settings_sync_stt_enabled_from_iter(DictionaryIterator *iter);
const char* settings_get_assistant_runtime();
