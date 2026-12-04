#pragma once

#include <pebble.h>

typedef struct {
  GFont zh_18;
  GFont title_en;
  GFont body_en;
  GFont small_en;
  GFont channel_hero;
} MicaFonts;

void fonts_init(void);
void fonts_deinit(void);
const MicaFonts *fonts_get(void);
