#include "radio_hud.h"

#include <stdio.h>

#include "../core/fonts.h"

GColor radio_hud_surface_color(MicaVoiceState state, uint8_t ui_shade) {
  if ((state == VoiceStatePreparing || state == VoiceStateRecording) && ui_shade >= 1) {
    return GColorWhite;
  }
  return GColorLightGray;
}

void radio_hud_draw_triangle_arrow(GContext *ctx, int16_t tip_x, int16_t mid_y, bool point_left) {
  graphics_context_set_fill_color(ctx, GColorBlack);
  const int16_t half_h = 4;
  for (int16_t dy = -half_h; dy <= half_h; ++dy) {
    int16_t ady = (dy < 0) ? -dy : dy;
    int16_t span = (half_h + 1) - ady;
    int16_t x0 = point_left ? (tip_x + ady) : (tip_x - half_h);
    graphics_fill_rect(ctx, GRect(x0, mid_y + dy, span, 1), 0, GCornerNone);
  }
}

void radio_hud_draw_top_clock(GContext *ctx, int16_t w, const char *time_str) {
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, (time_str && time_str[0]) ? time_str : "12:00",
      fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
      GRect(0, -1, w, RADIO_HUD_HEADER_H),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, GRect(0, RADIO_HUD_HEADER_H, w, 1), 0, GCornerNone);
}

void radio_hud_draw_status_strip(GContext *ctx,
                                 int16_t w,
                                 GColor surface,
                                 MicaVoiceState state,
                                 uint8_t elapsed_sec,
                                 bool bt_connected,
                                 uint8_t standby_phase,
                                 uint8_t scan_pos) {
  const int16_t pad = RADIO_HUD_PAD;
  const int16_t box_w = w - pad * 2;
  const int16_t top_y = RADIO_HUD_TOP_Y;
  const int16_t top_h = RADIO_HUD_TOP_H;

  const GRect top_box = GRect(pad, top_y, box_w, top_h);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_round_rect(ctx, top_box, 5);

  const int16_t badge_h = 20;
  const int16_t badge_y = top_y + (top_h - badge_h) / 2;
  const GRect tx_badge = GRect(pad + 6, badge_y, 50, badge_h);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, tx_badge, 4, GCornersAll);
  graphics_context_set_text_color(ctx, surface);

  const char *left_badge;
  if (state == VoiceStateRecording) {
    left_badge = "TX ON";
  } else if (state == VoiceStatePreparing || state == VoiceStateProbing) {
    left_badge = "PREP";
  } else if (state == VoiceStateTranscribing) {
    left_badge = "RX";
  } else {
    left_badge = (standby_phase % 2 == 0) ? "TX/RX" : "RX ·";
  }
  graphics_draw_text(ctx, left_badge, fonts_get()->small_en,
      GRect(tx_badge.origin.x, tx_badge.origin.y + 1, tx_badge.size.w, 16),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  const GRect mid_badge = GRect(pad + 62, badge_y, 52, badge_h);
  char mid_buf[16];
  bool mid_inverted = false;
  if (state == VoiceStateRecording) {
    snprintf(mid_buf, sizeof(mid_buf), "REC %ds", (int)elapsed_sec);
  } else if (state == VoiceStatePreparing) {
    snprintf(mid_buf, sizeof(mid_buf), "WAIT");
  } else if (state == VoiceStateTranscribing) {
    snprintf(mid_buf, sizeof(mid_buf), "STT");
  } else if (state == VoiceStateProbing) {
    snprintf(mid_buf, sizeof(mid_buf), "INIT");
  } else if (bt_connected) {
    snprintf(mid_buf, sizeof(mid_buf), "SQL");
  } else {
    snprintf(mid_buf, sizeof(mid_buf), "NO BT");
    mid_inverted = true;
  }

  if (mid_inverted) {
    graphics_context_set_fill_color(ctx, GColorBlack);
    graphics_fill_rect(ctx, mid_badge, 4, GCornersAll);
    graphics_context_set_text_color(ctx, GColorWhite);
  } else {
    graphics_context_set_stroke_color(ctx, GColorBlack);
    graphics_context_set_stroke_width(ctx, 2);
    graphics_draw_round_rect(ctx, mid_badge, 4);
    graphics_context_set_text_color(ctx, GColorBlack);
  }
  graphics_draw_text(ctx, mid_buf, fonts_get()->small_en,
      GRect(mid_badge.origin.x, mid_badge.origin.y + 1, mid_badge.size.w, 16),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  // 5 stepped RF/battery signal bars
  const BatteryChargeState bat = battery_state_service_peek();
  int lit_bars = 0;
  if (state == VoiceStateRecording || state == VoiceStatePreparing) {
    lit_bars = 5;
  } else if (state == VoiceStateTranscribing) {
    lit_bars = 3 + (scan_pos % 2);
  } else if (state == VoiceStateProbing) {
    lit_bars = 3 + (standby_phase % 2);
  } else if (bt_connected) {
    lit_bars = (bat.charge_percent >= 80) ? 5 :
               (bat.charge_percent >= 60) ? 4 :
               (bat.charge_percent >= 40) ? 3 :
               (bat.charge_percent >= 20) ? 2 : 1;
    if (lit_bars >= 3 && (standby_phase == 3 || standby_phase == 9)) {
      lit_bars--;
    }
  }

  const int16_t bars_right = pad + box_w - 8;
  const int16_t bar_w = 5;
  const int16_t bar_gap = 3;
  const int16_t bar_base_y = top_y + top_h - 5;
  for (int i = 0; i < 5; ++i) {
    int16_t bh = 5 + i * 3;
    int16_t bx = bars_right - (5 - i) * (bar_w + bar_gap) + bar_gap;
    GRect br = GRect(bx, bar_base_y - bh, bar_w, bh);
    if (i < lit_bars) {
      graphics_context_set_fill_color(ctx, GColorBlack);
      graphics_fill_rect(ctx, br, 0, GCornerNone);
    } else {
      graphics_context_set_stroke_color(ctx, GColorBlack);
      graphics_context_set_stroke_width(ctx, 1);
      graphics_draw_rect(ctx, br);
    }
  }
}

void radio_hud_draw_smeter(GContext *ctx,
                           int16_t w,
                           int16_t meter_y,
                           MicaVoiceState state,
                           uint8_t env,
                           uint8_t peak_hold,
                           bool bt_connected,
                           uint8_t standby_phase,
                           uint8_t scan_pos) {
  const int16_t pad = RADIO_HUD_PAD;
  const int16_t box_w = w - pad * 2;
  const GRect meter_box = GRect(pad, meter_y, box_w, RADIO_HUD_METER_H);
  graphics_context_set_stroke_color(ctx, GColorBlack);
  graphics_context_set_stroke_width(ctx, 2);
  graphics_draw_round_rect(ctx, meter_box, 5);

  const int seg_count = 14;
  const int16_t seg_w = 9;
  const int16_t seg_gap = 3;
  const int16_t total_seg_w = seg_count * seg_w + (seg_count - 1) * seg_gap;
  const int16_t seg_x0 = (w - total_seg_w) / 2;
  const int16_t seg_h = 13;
  const int16_t seg_top_y = meter_y + 8;
  const int16_t seg_base_y = seg_top_y + seg_h;

  int lit_segs = 0;
  int peak_seg = -1;
  int scan_a = -1;
  int scan_b = -1;

  if (state == VoiceStatePreparing || state == VoiceStateRecording) {
    lit_segs = (env * seg_count + 127) / 255;
    if (env >= 14 && lit_segs < 1) lit_segs = 1;
    if (lit_segs > seg_count) lit_segs = seg_count;
    if (peak_hold >= 18) {
      peak_seg = ((int)peak_hold * (seg_count - 1) + 127) / 255;
      if (peak_seg >= seg_count) peak_seg = seg_count - 1;
    }
  } else if (state == VoiceStateTranscribing) {
    scan_a = scan_pos;
    scan_b = scan_pos + 1;
  } else {
    static const uint8_t s_idle_rf[12] = {1, 2, 1, 1, 2, 2, 1, 1, 2, 1, 1, 0};
    lit_segs = bt_connected ? s_idle_rf[standby_phase % 12] : 0;
  }

  for (int i = 0; i < seg_count; ++i) {
    int16_t sx = seg_x0 + i * (seg_w + seg_gap);
    GRect sr = GRect(sx, seg_top_y, seg_w, seg_h);
    bool filled = (i < lit_segs) || (i == peak_seg) || (i == scan_a) || (i == scan_b);
    if (filled) {
      graphics_context_set_fill_color(ctx, GColorBlack);
      graphics_fill_rect(ctx, sr, 0, GCornerNone);
    } else {
      graphics_context_set_stroke_color(ctx, GColorBlack);
      graphics_context_set_stroke_width(ctx, 1);
      graphics_draw_rect(ctx, sr);
    }
  }

  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, GRect(seg_x0, seg_base_y + 1, total_seg_w, 1), 0, GCornerNone);

  graphics_context_set_text_color(ctx, GColorBlack);
  GFont scale_font = fonts_get()->small_en;
  const int16_t scale_y = seg_base_y + 2;
  graphics_draw_text(ctx, "-20", scale_font,
      GRect(seg_x0 - 2, scale_y, 30, 16),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, "0", scale_font,
      GRect(w / 2 - 10, scale_y, 20, 16),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  graphics_draw_text(ctx, "+3", scale_font,
      GRect(seg_x0 + total_seg_w - 26, scale_y, 28, 16),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
}

void radio_hud_draw_bottom_bar(GContext *ctx,
                               Layer *layer,
                               int16_t w,
                               int16_t h,
                               MicaVoiceState state,
                               bool zh) {
  const int16_t pad = RADIO_HUD_PAD;
  const int16_t box_w = w - pad * 2;
  const int16_t ptt_y = h - RADIO_HUD_PTT_H - 6;
  GFont ptt_font = zh ? fonts_get()->zh_18 : fonts_get()->small_en;

  GRect mic_acc = GRectZero;
  bool has_mic_acc = false;
#if PBL_API_EXISTS(layer_get_mic_accessory_bounds)
  has_mic_acc = layer_get_mic_accessory_bounds(layer, &mic_acc) &&
      mic_acc.size.w >= 40 && mic_acc.size.h >= 16;
#endif

  if ((state == VoiceStatePreparing || state == VoiceStateRecording) && has_mic_acc) {
    const GRect acc_pill = GRect(mic_acc.origin.x + 4, mic_acc.origin.y + 3,
                                 mic_acc.size.w - 10, mic_acc.size.h - 6);
    graphics_context_set_fill_color(ctx, GColorBlack);
    graphics_fill_rect(ctx, acc_pill, 5, GCornersAll);
    graphics_context_set_text_color(ctx, GColorWhite);
    const char *acc_label = (state == VoiceStatePreparing)
        ? (zh ? "准备录音·取消" : "PREP·CANCEL")
        : (zh ? "短按发送·取消" : "SEL:SEND·BK");
    graphics_draw_text(ctx, acc_label, ptt_font,
        GRect(acc_pill.origin.x + 2, acc_pill.origin.y + 5, acc_pill.size.w - 4, acc_pill.size.h - 4),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
    return;
  }

  const GRect ptt_box = GRect(pad, ptt_y, box_w, RADIO_HUD_PTT_H);
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, ptt_box, 5, GCornersAll);
  graphics_context_set_text_color(ctx, GColorWhite);

  const char *ptt_label;
  if (state == VoiceStateRecording) {
    ptt_label = zh ? "短按发送 · 返回取消" : "SELECT: SEND · BACK: CANCEL";
  } else if (state == VoiceStatePreparing) {
    ptt_label = zh ? "正在准备录音 · 取消" : "PREPARING · CANCEL";
  } else if (state == VoiceStateTranscribing) {
    ptt_label = zh ? "正在识别 · 返回取消" : "TRANSCRIBING · BACK: CANCEL";
  } else if (state == VoiceStateProbing) {
    ptt_label = zh ? "准备录音 · 返回取消" : "STARTING · BACK: CANCEL";
  } else {
    ptt_label = zh ? "短按打开 · 长按说话" : "CLICK: OPEN · HOLD: TALK";
  }
  graphics_draw_text(ctx, ptt_label, ptt_font,
      GRect(ptt_box.origin.x + 6, ptt_box.origin.y + 6, ptt_box.size.w - 12, ptt_box.size.h - 4),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}
