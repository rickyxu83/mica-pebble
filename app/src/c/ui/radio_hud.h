#pragma once

#include <pebble.h>
#include <stdbool.h>
#include <stdint.h>

#include "../service/voice_engine.h"

// Exact preserved Walkie-Talkie LCD geometry for Emery (200x228).
#define RADIO_HUD_HEADER_H       21
#define RADIO_HUD_PAD            8
#define RADIO_HUD_TOP_Y          (RADIO_HUD_HEADER_H + 6)
#define RADIO_HUD_TOP_H          28
#define RADIO_HUD_PTT_H          32
#define RADIO_HUD_METER_H        42

GColor radio_hud_surface_color(MicaVoiceState state, uint8_t ui_shade);
void radio_hud_draw_triangle_arrow(GContext *ctx, int16_t tip_x, int16_t mid_y, bool point_left);
void radio_hud_draw_top_clock(GContext *ctx, int16_t w, const char *time_str);
void radio_hud_draw_status_strip(GContext *ctx,
                                 int16_t w,
                                 GColor surface,
                                 MicaVoiceState state,
                                 uint8_t elapsed_sec,
                                 bool bt_connected,
                                 uint8_t standby_phase,
                                 uint8_t scan_pos);
void radio_hud_draw_smeter(GContext *ctx,
                           int16_t w,
                           int16_t meter_y,
                           MicaVoiceState state,
                           uint8_t env,
                           uint8_t peak_hold,
                           bool bt_connected,
                           uint8_t standby_phase,
                           uint8_t scan_pos);
void radio_hud_draw_bottom_bar(GContext *ctx,
                               Layer *layer,
                               int16_t w,
                               int16_t h,
                               MicaVoiceState state,
                               bool zh);
